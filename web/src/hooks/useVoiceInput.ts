import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Room, Track } from 'livekit-client';
import { publishMedia, unpublishMedia } from '../utils/pairMedia';
import type { DenoiseMode } from '../types';
import { createVoiceInput, readVoiceSettings, type VoiceSettings } from '../utils/voiceInput';

import { gateThreshold, updateVoicePreferences } from '../utils/micTuning';

type Graph = Awaited<ReturnType<typeof createVoiceInput>>;

export function useVoiceInput(roomRef: React.RefObject<Room | null>, connected: boolean, canPublish:(room:Room)=>boolean) {
  const [settings, setSettings] = useState(readVoiceSettings);
  const denoiseMode = settings.denoise;
  const [manual, setManual] = useState(false);
  const [held, setHeld] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [testing, setTesting] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [level, setLevel] = useState(-90);
  const [detectorLevel, setDetectorLevel] = useState(-90);
  const [meter,setMeter]=useState({peak:-90,reduction:0,threshold:-53});
  const [denoiseLevels, setDenoiseLevels] = useState<{ before: number; after: number } | null>(null);
  const [status, setStatus] = useState('');
  const [captureFailed, setCaptureFailed] = useState(false);
  const [processorFallback, setProcessorFallback] = useState(false);
  const [graph, setGraph] = useState<Graph>();
  const graphRef = useRef<Graph>();
  const [published, setPublished] = useState<Graph>();
  const publishQueue = useRef(Promise.resolve());
  const connectedRef = useRef(false);
  const heldRef = useRef(false);
  const manualRef = useRef(false);
  const voiceActive = useRef(false);
  const floor = useRef(-65);
  const disconnectedDevice=useRef<string>();
  const lastVoice = useRef(-Infinity);

  const silence = useCallback(() => {
    graphRef.current?.setSending(false);
    voiceActive.current = false;
    lastVoice.current = -Infinity;
    setMicEnabled(false);
  }, []);

  const setPtt = useCallback((down: boolean) => {
    if (down && (!connectedRef.current || !roomRef.current || !canPublish(roomRef.current))) return;
    if (heldRef.current === down) return;
    heldRef.current = down;
    setHeld(down);
    if (!down) silence();
  }, [silence,roomRef,canPublish]);

  const setMicActive = useCallback((enable: boolean) => {
    if (enable && (!connectedRef.current || !roomRef.current || !canPublish(roomRef.current))) return;
    if (enable) setCaptureFailed(false);
    else { setPtt(false); silence(); }
    manualRef.current = enable;
    setManual(enable);
  }, [silence,setPtt,roomRef,canPublish]);

  const localTest=useRef(false);
  const stopTest = useCallback(() => {
    if(localTest.current){
      graphRef.current?.endTest();
      lastVoice.current=-Infinity;
      localTest.current=false;
    }
    setTesting(false);
    setPtt(false);
  }, [setPtt]);

  const suspend = useCallback(() => {
    connectedRef.current = false;
    silence();
    setPtt(false);
  }, [setPtt, silence]);

  const reset = useCallback(() => {
    suspend();
    setMicActive(false);
    stopTest();
  }, [setMicActive, stopTest, suspend]);

  const needsCapture = !captureFailed && (testing || (connected && !deafened &&
    (settings.mode === 'ptt' || manual || held)));

  useLayoutEffect(() => {
    connectedRef.current = connected;
  }, [connected]);

  useEffect(() => {
    if (!needsCapture) {
      setStatus(current => current === '正在准备麦克风…' ? '' : current);
      return;
    }
    const abort = new AbortController();
    let current: Graph | undefined;
    setStatus('正在准备麦克风…');
    const ended = (unplugged=true) => {
      if(abort.signal.aborted)return;
      disconnectedDevice.current=unplugged?settings.input:undefined;
      silence();
      setPtt(false);
      setMicActive(false);
      stopTest();
      setCaptureFailed(true);
      setStatus('麦克风已断开，请重新选择设备或重试');
    };
    const onProcessorFailure = () => {
      if (abort.signal.aborted) return;
      silence();
      setPtt(false);
      setProcessorFallback(true);
    };
    const requestedMode = processorFallback && denoiseMode === 'rnnoise' ? 'browser' : denoiseMode;
    void createVoiceInput(settings.input, requestedMode, () => ended(), onProcessorFailure, abort.signal, settings.autoGain).then(value => {
      if (abort.signal.aborted) return;
      disconnectedDevice.current=undefined;
      floor.current=-65;
      lastVoice.current=-Infinity;
      current = value;
      graphRef.current = value;
      setGraph(value);
      setStatus(value.mode === 'rnnoise' ? 'RNNoise 降噪就绪'
        : denoiseMode === 'rnnoise' ? 'RNNoise 不可用，当前使用浏览器标准降噪'
          : value.mode === 'browser' ? '标准降噪就绪' : '原声模式就绪');
    }).catch(error => {
      if (abort.signal.aborted) return;
      ended(false);
      setStatus(`麦克风不可用：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => {
      silence();
      current?.setSending(false);
      if (graphRef.current === current) graphRef.current = undefined;
      abort.abort();
      setGraph(undefined);
      setLevel(-90);
      setDetectorLevel(-90);
      setMeter({peak:-90,reduction:0,threshold:-53});
    };
  }, [needsCapture, settings.input, settings.autoGain, denoiseMode, processorFallback, setMicActive, setPtt, silence, stopTest]);

  useEffect(() => {
    if(!captureFailed||disconnectedDevice.current!==settings.input||!navigator.mediaDevices)return;
    let cancelled=false;
    const check=async()=>{
      const list=await navigator.mediaDevices.enumerateDevices().catch(()=>[]);
      if(cancelled||!list.some(d=>d.kind==='audioinput'&&d.deviceId===(settings.input||'default')))return;
      // Restore availability, never re-arm an open microphone after hot unplug.
      setCaptureFailed(false);
      setStatus('麦克风已恢复，请重新开麦或按键发话');
    };
    navigator.mediaDevices.addEventListener('devicechange',check);
    void check();
    return ()=>{cancelled=true;navigator.mediaDevices.removeEventListener('devicechange',check)};
  },[captureFailed,settings.input]);

  useEffect(() => {
    if (!graph || !connected || testing || deafened) return;
    const room = roomRef.current;
    if (!room) return;
    let cancelled = false;
    let didPublish = false;
    publishQueue.current = publishQueue.current.then(async () => {
      if (cancelled || !canPublish(room) || graph.track.readyState !== 'live') return;
      await publishMedia(room, graph.track, { source: Track.Source.Microphone, dtx: true });
      didPublish = true;
      if (!cancelled && canPublish(room)) setPublished(graph);
    }).catch(error => {
      if (!cancelled) setStatus(`麦克风发布失败：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => {
      cancelled = true;
      graph.setSending(false);
      setPublished(current => current === graph ? undefined : current);
      publishQueue.current = publishQueue.current.then(async () => {
        if (didPublish) await unpublishMedia(room, graph.track, false);
      }).catch(() => {});
    };
  }, [connected, graph, roomRef, canPublish, testing, deafened]);

  useLayoutEffect(() => {
    if (!graph) return;
    graph.setGain(settings.gain);
    graph.setDelay(settings.mode === 'activity' ? 0.075 : 0);
  }, [graph, settings.gain, settings.mode]);

  useLayoutEffect(() => {
    if (!graph || (!testing && !connected)) return;
    const denoiseMeter = testing && graph.mode === 'rnnoise' ? graph.createDenoiseMeter() : undefined;
    let meterTick = 0;
    const update = () => {
      const now = performance.now();
      if (settings.mode === 'activity' || testing) {
        const reading=testing&&meterTick++%4===0?graph.readInput():undefined;
        const input=reading?.rms??graph.inputLevel();
        const threshold = gateThreshold(floor.current,settings.sensitivity);
        if (input < threshold || input < floor.current) {
          floor.current += (Math.max(input, -80) - floor.current) * 0.025;
        }
        if (input >= threshold - (voiceActive.current ? 4 : 0)) lastVoice.current = now;
        if (reading) {
          setLevel(graph.outputLevel());
          setDetectorLevel(input);
          setMeter({threshold,peak:reading.peak,reduction:graph.reduction()});
          if (denoiseMeter) setDenoiseLevels(denoiseMeter.read());
        }
      }
      const allow = connectedRef.current && !!roomRef.current && canPublish(roomRef.current) &&
        graphRef.current===graph && published === graph &&
        !testing && !localTest.current && !deafened && settings.gain>0;
      const active = settings.mode === 'ptt' ? heldRef.current :
        settings.mode === 'activity' ? manualRef.current && now - lastVoice.current < 220 :
          manualRef.current || heldRef.current;
      const sending = allow && active;
      if (sending !== voiceActive.current) {
        graph.setSending(sending, heldRef.current && !manualRef.current);
        voiceActive.current = sending;
        setMicEnabled(sending);
      }
    };
    update();
    if (settings.mode === 'activity' || testing) {
      const timer = window.setInterval(update, 20);
      return () => {
        clearInterval(timer);
        if (denoiseMeter) {
          denoiseMeter.dispose();
          setDenoiseLevels(null);
        }
      };
    }
  }, [connected, deafened, graph, held, manual, published, settings.mode, settings.sensitivity, settings.gain, testing, canPublish,roomRef]);

  const updateSettings = useCallback((patch: Partial<VoiceSettings>) => {
    const recapture=patch.input!==undefined||patch.denoise!==undefined||patch.autoGain!==undefined;
    if (recapture || patch.mode !== undefined || patch.key !== undefined || patch.gain===0) {
      silence();
      setPtt(false);
    }
    if (patch.mode !== undefined) setMicActive(false);
    if (recapture || patch.mode !== undefined) setCaptureFailed(false);
    if (recapture) setProcessorFallback(false);
    setSettings(prev => updateVoicePreferences(prev,patch));
  }, [setMicActive, setPtt, silence]);

  const switchDenoiseMode = (denoise: DenoiseMode) => updateSettings({ denoise });

  useEffect(() => {
    try { localStorage.setItem('syncstage_voice_settings', JSON.stringify(settings)); } catch {}
  }, [settings]);

  const toggleDeafen = () => {
    silence();
    setPtt(false);
    stopTest();
    setDeafened(value => !value);
  };

  const startTest = () => {
    silence();
    setPtt(false);
    setCaptureFailed(false);
    setProcessorFallback(false);
    localTest.current=true;
    setTesting(true);
  };

  return {
    settings, updateSettings, denoiseMode, switchDenoiseMode, status, level, detectorLevel, meter, denoiseLevels, testing, graph,
    micEnabled, manual, held, deafened, captureFailed, reset, suspend, silence, setPtt, setMicActive,
    toggleMic: () => setMicActive(!manualRef.current && !heldRef.current), toggleDeafen, startTest, stopTest,
    retry: () => setCaptureFailed(false),
  };
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Room, Track } from 'livekit-client';
import { publishMedia, unpublishMedia } from '../utils/pairMedia';
import type { DenoiseMode } from '../types';
import { createVoiceInput, readVoiceSettings, type VoiceSettings } from '../utils/voiceInput';

type Graph = Awaited<ReturnType<typeof createVoiceInput>>;

export function useVoiceInput(roomRef: React.RefObject<Room | null>, connected: boolean) {
  const [settings, setSettings] = useState(readVoiceSettings);
  const denoiseMode = settings.denoise;
  const [manual, setManual] = useState(false);
  const [held, setHeld] = useState(false);
  const [deafened, setDeafened] = useState(false);
  const [testing, setTesting] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [level, setLevel] = useState(-90);
  const [detectorLevel, setDetectorLevel] = useState(-90);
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
  const lastVoice = useRef(-Infinity);

  const silence = useCallback(() => {
    graphRef.current?.setSending(false);
    voiceActive.current = false;
    lastVoice.current = -Infinity;
    setMicEnabled(false);
  }, []);

  const setPtt = useCallback((down: boolean) => {
    if (heldRef.current === down) return;
    heldRef.current = down;
    setHeld(down);
    if (!down) silence();
  }, [silence]);

  const setMicActive = useCallback((enable: boolean) => {
    if (enable) setCaptureFailed(false);
    else silence();
    manualRef.current = enable;
    setManual(enable);
  }, [silence]);

  const stopTest = useCallback(() => {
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
    const ended = () => {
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
    void createVoiceInput(settings.input, requestedMode, ended, onProcessorFailure, abort.signal).then(value => {
      if (abort.signal.aborted) return;
      current = value;
      graphRef.current = value;
      setGraph(value);
      setStatus(value.mode === 'rnnoise' ? 'RNNoise 降噪就绪'
        : denoiseMode === 'rnnoise' ? 'RNNoise 不可用，当前使用浏览器标准降噪'
          : value.mode === 'browser' ? '标准降噪就绪' : '原声模式就绪');
    }).catch(error => {
      if (abort.signal.aborted) return;
      ended();
      setStatus(`麦克风不可用：${error instanceof Error ? error.message : String(error)}`);
    });
    return () => {
      current?.setSending(false);
      if (graphRef.current === current) graphRef.current = undefined;
      abort.abort();
      setGraph(undefined);
      setLevel(-90);
      setDetectorLevel(-90);
    };
  }, [needsCapture, settings.input, denoiseMode, processorFallback, setMicActive, setPtt, silence, stopTest]);

  useEffect(() => {
    if (!graph || !connected) return;
    const room = roomRef.current;
    if (!room) return;
    let cancelled = false;
    let didPublish = false;
    publishQueue.current = publishQueue.current.then(async () => {
      if (cancelled || graph.track.readyState !== 'live') return;
      await publishMedia(room, graph.track, { source: Track.Source.Microphone, dtx: true });
      didPublish = true;
      if (!cancelled && roomRef.current === room) setPublished(graph);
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
  }, [connected, graph, roomRef]);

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
        const input = graph.inputLevel();
        const threshold = settings.sensitivity ?? Math.min(-25, Math.max(-56, floor.current + 12));
        if (input < threshold || input < floor.current) {
          floor.current += (Math.max(input, -80) - floor.current) * 0.025;
        }
        if (input >= threshold - (voiceActive.current ? 4 : 0)) lastVoice.current = now;
        if (testing && meterTick++ % 4 === 0) {
          setLevel(graph.outputLevel());
          setDetectorLevel(input);
          if (denoiseMeter) setDenoiseLevels(denoiseMeter.read());
        }
      }
      const allow = connectedRef.current && published === graph && !testing && !deafened;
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
  }, [connected, deafened, graph, held, manual, published, settings.mode, settings.sensitivity, testing]);

  const updateSettings = useCallback((patch: Partial<VoiceSettings>) => {
    if (patch.input !== undefined || patch.denoise !== undefined || patch.mode !== undefined || patch.key !== undefined) {
      silence();
      setPtt(false);
    }
    if (patch.mode !== undefined) setMicActive(false);
    if (patch.input !== undefined || patch.denoise !== undefined || patch.mode !== undefined) setCaptureFailed(false);
    if (patch.input !== undefined || patch.denoise !== undefined) setProcessorFallback(false);
    setSettings(prev => ({ ...prev, ...patch }));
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
    setTesting(true);
  };

  return {
    settings, updateSettings, denoiseMode, switchDenoiseMode, status, level, detectorLevel, denoiseLevels, testing, graph,
    micEnabled, manual, held, deafened, captureFailed, reset, suspend, silence, setPtt, setMicActive,
    toggleMic: () => setMicActive(!manualRef.current), toggleDeafen, startTest, stopTest,
    retry: () => setCaptureFailed(false),
  };
}

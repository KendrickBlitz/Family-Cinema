use super::*;
use windows::{
    Win32::{Graphics::Dxgi::IDXGIDevice, System::Performance::*},
    core::{PCWSTR, w},
};

struct Query(PDH_HQUERY);
impl Drop for Query {
    fn drop(&mut self) {
        unsafe {
            PdhCloseQuery(self.0);
        }
    }
}
fn sample(counter: PDH_HCOUNTER, adapter: &str) -> Option<u32> {
    let mut bytes = 0;
    let mut count = 0;
    unsafe {
        PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, None);
        if bytes == 0 || bytes > 8 * 1024 * 1024 {
            return None;
        }
        let mut buf = vec![0u64; (bytes as usize).div_ceil(8)];
        let ptr = buf.as_mut_ptr().cast::<PDH_FMT_COUNTERVALUE_ITEM_W>();
        if PdhGetFormattedCounterArrayW(counter, PDH_FMT_DOUBLE, &mut bytes, &mut count, Some(ptr))
            != 0
            || count as usize * std::mem::size_of::<PDH_FMT_COUNTERVALUE_ITEM_W>() > buf.len() * 8
        {
            return None;
        }
        let mut engines = HashMap::new();
        for item in std::slice::from_raw_parts(ptr, count as usize) {
            if item.FmtValue.CStatus > 1 || item.szName.is_null() {
                continue;
            }
            let Ok(name) = item.szName.to_string() else {
                continue;
            };
            if !name.contains("engtype_3D") {
                continue;
            }
            let name = name.to_ascii_lowercase();
            let Some((_, engine)) = name.split_once(adapter) else {
                continue;
            };
            let n = item.FmtValue.Anonymous.doubleValue;
            if n.is_finite() && n >= 0. {
                *engines.entry(engine.to_owned()).or_insert(0.) += n;
            }
        }
        engines.values().map(|n| n.round().min(100.) as u32).max()
    }
}
#[derive(Default)]
pub(super) struct Guard {
    value: Option<Arc<AtomicU32>>,
    pub load: Option<u32>,
    pub protected: bool,
    hot: u8,
    slow: u8,
    recovered: u8,
    cool: u8,
    pub cap: u32,
    device: Option<IDXGIDevice>,
    luid: Option<(i32, u32)>,
}
fn needs_adapter_rebind(current_luid: Option<(i32, u32)>, next_luid: (i32, u32)) -> bool {
    current_luid != Some(next_luid)
}
impl Guard {
    pub fn attach(&mut self, device: &ID3D11Device) {
        let Ok(gpu) = device.cast::<IDXGIDevice>() else {
            return;
        };
        let Ok(desc) = (unsafe { gpu.GetAdapter().and_then(|a| a.GetDesc()) }) else {
            return;
        };
        let raw_luid = desc.AdapterLuid;
        let luid = (raw_luid.HighPart, raw_luid.LowPart);
        if self.value.is_some() && !needs_adapter_rebind(self.luid, luid) {
            if self.device.as_ref() != Some(&gpu) {
                self.device = Some(gpu);
                self.protected = false;
            }
            return;
        }
        let adapter = format!(
            "luid_0x{:08x}_0x{:08x}_",
            raw_luid.HighPart as u32, raw_luid.LowPart
        );
        let value = Arc::new(AtomicU32::new(101));
        let out = Arc::downgrade(&value);
        self.device = Some(gpu);
        self.luid = Some(luid);
        self.protected = false;
        self.cap = 0;
        self.hot = 0;
        self.slow = 0;
        self.recovered = 0;
        self.cool = 0;
        self.value = Some(value);
        // PDH enumeration may block. Never run it in the frame loop.
        let _ = std::thread::Builder::new()
            .name("screen-gpu".into())
            .spawn(move || unsafe {
                let mut q = PDH_HQUERY::default();
                if PdhOpenQueryW(PCWSTR::null(), 0, &mut q) != 0 {
                    return;
                }
                let query = Query(q);
                let mut counter = PDH_HCOUNTER::default();
                if PdhAddEnglishCounterW(
                    query.0,
                    w!("\\GPU Engine(*)\\Utilization Percentage"),
                    0,
                    &mut counter,
                ) != 0
                {
                    return;
                }
                PdhCollectQueryData(query.0);
                loop {
                    std::thread::sleep(Duration::from_millis(900));
                    let Some(v) = out.upgrade() else { break };
                    let load = if PdhCollectQueryData(query.0) == 0 {
                        sample(counter, &adapter)
                    } else {
                        None
                    };
                    v.store(load.unwrap_or(101), Ordering::Relaxed);
                }
            });
    }
    pub fn observe(&mut self, fps: u32, encode_ms: f64, actual_fps: f64) {
        let Some(v) = self.value.as_ref() else { return };
        let n = v.load(Ordering::Relaxed);
        let before = self.protected;
        self.tick((n <= 100).then_some(n), fps, encode_ms, actual_fps);
        if self.protected != before
            && let Some(device) = &self.device
        {
            // Only the capture device, never the game, driver or system settings.
            unsafe {
                if device
                    .SetGPUThreadPriority(if self.protected { -1 } else { 0 })
                    .is_err()
                {
                    self.protected = before;
                }
            }
        }
    }
    fn tick(&mut self, load: Option<u32>, fps: u32, ms: f64, actual_fps: f64) {
        self.load = load;
        let busy = load.is_some_and(|n| n >= 92);
        let cool = load.is_none_or(|n| n <= 83);
        self.hot = if busy { self.hot.saturating_add(1) } else { 0 };
        self.cool = if cool { self.cool.saturating_add(1) } else { 0 };
        self.slow = if busy && ms > 800. / fps as f64 && actual_fps < 0.94 * fps as f64 {
            self.slow.saturating_add(1)
        } else {
            0
        };
        self.recovered = if self.cap > 0 && ms < 500. / fps as f64 {
            self.recovered.saturating_add(1)
        } else {
            0
        };
        if self.recovered >= 8 {
            self.cap = 0
        }
        if self.hot >= 2 {
            self.protected = true
        }
        // A busy GPU alone must never reduce the audience FPS.
        if self.slow >= 3 && fps > 48 {
            self.cap = 48
        }
        if self.cool >= 4 {
            self.protected = false;
            self.cap = 0
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restore_capture_when_encoder_recovers_even_if_game_stays_busy() {
        let mut g = Guard::default();
        for _ in 0..3 {
            g.tick(Some(98), 60, 14., 50.)
        }
        assert_eq!(g.cap, 48);
        for _ in 0..8 {
            g.tick(Some(98), 60, 6., 48.)
        }
        assert_eq!(g.cap, 0);
        assert!(g.protected);
        for _ in 0..4 {
            g.tick(None, 60, 6., 48.)
        }
        assert!(!g.protected);
        for _ in 0..6 {
            g.tick(Some(98), 30, 30., 24.)
        }
        assert_eq!(g.cap, 0);
    }
    #[test]
    fn rebinds_only_when_adapter_luid_changes() {
        assert!(needs_adapter_rebind(None, (0, 1)));
        assert!(!needs_adapter_rebind(Some((0, 1)), (0, 1)));
        assert!(needs_adapter_rebind(Some((0, 1)), (0, 2)));
        assert!(needs_adapter_rebind(Some((0, 1)), (1, 1)));
    }
    #[test]
    fn load_alone_keeps_sixty_and_pressure_recovers() {
        let mut g = Guard::default();
        for _ in 0..5 {
            g.tick(Some(99), 60, 3., 60.)
        }
        assert!(g.protected);
        assert_eq!(g.cap, 0);
        for _ in 0..3 {
            g.tick(Some(97), 60, 16., 52.)
        }
        assert_eq!(g.cap, 48);
        for _ in 0..4 {
            g.tick(Some(71), 60, 3., 60.)
        }
        assert!(!g.protected);
        assert_eq!(g.cap, 0);
    }
}

// Local viewer telemetry. This sampler owns no D3D device, encoder or capture session.
// Multiple adapters may serve the WebView and SR worker. Use the busiest 3D engine.
pub(crate) fn viewer_gpu() -> Value {
    use std::sync::{OnceLock, mpsc};
    use windows::Win32::Graphics::Dxgi::{CreateDXGIFactory1, IDXGIFactory1};
    struct Meter {
        tick: mpsc::SyncSender<()>,
        latest: Arc<Mutex<Option<(Instant, Value)>>>,
    }
    static METER: OnceLock<Mutex<Option<Meter>>> = OnceLock::new();
    let mut meter = METER.get_or_init(Default::default).lock().unwrap();
    if let Some(m) = meter.as_ref() {
        if !matches!(
            m.tick.try_send(()),
            Err(mpsc::TrySendError::Disconnected(_))
        ) {
            return m
                .latest
                .lock()
                .unwrap()
                .as_ref()
                .filter(|(t, _)| t.elapsed() < Duration::from_secs(3))
                .map_or(Value::Null, |(_, v)| v.clone());
        }
    }
    let (tick, rx) = mpsc::sync_channel(1);
    let latest = Arc::new(Mutex::new(None));
    let output = latest.clone();
    let worker = std::thread::Builder::new()
        .name("viewer-gpu".into())
        .spawn(move || unsafe {
            let mut nvidia = false;
            if let Ok(factory) = CreateDXGIFactory1::<IDXGIFactory1>() {
                for i in 0..16 {
                    let Ok(a) = factory.EnumAdapters1(i) else {
                        break;
                    };
                    nvidia |= a.GetDesc1().is_ok_and(|d| d.VendorId == 0x10de);
                }
            }
            let mut q = PDH_HQUERY::default();
            if PdhOpenQueryW(PCWSTR::null(), 0, &mut q) != 0 {
                return;
            }
            let query = Query(q);
            let mut counter = PDH_HCOUNTER::default();
            if PdhAddEnglishCounterW(
                query.0,
                w!("\\GPU Engine(*)\\Utilization Percentage"),
                0,
                &mut counter,
            ) != 0
            {
                return;
            }
            PdhCollectQueryData(query.0);
            let mut last = Instant::now();
            loop {
                std::thread::sleep(Duration::from_millis(900));
                if rx.try_recv().is_ok() {
                    last = Instant::now()
                }
                if last.elapsed() > Duration::from_secs(3) {
                    break;
                }
                let load = if PdhCollectQueryData(query.0) == 0 {
                    sample(counter, "luid_")
                } else {
                    None
                };
                *output.lock().unwrap() =
                    Some((Instant::now(), json!({"load":load,"nvidia":nvidia})));
            }
        });
    if worker.is_ok() {
        *meter = Some(Meter { tick, latest });
    }
    Value::Null
}

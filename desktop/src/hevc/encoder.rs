use anyhow::{Context, Result, bail, ensure};
use std::{
    mem::ManuallyDrop,
    ptr, slice,
    sync::mpsc,
    time::{Duration, Instant},
};
use windows::{
    Win32::{
        Foundation::E_NOTIMPL,
        Graphics::{Direct3D11::*, Dxgi::IDXGIDevice},
        Media::MediaFoundation::*,
        System::{Com::CoTaskMemFree, Variant::VARIANT},
    },
    core::{GUID, Interface, Ref, implement},
};

struct MediaFoundation;
impl Drop for MediaFoundation {
    fn drop(&mut self) {
        unsafe {
            let _ = MFShutdown();
        }
    }
}

struct Activation(IMFActivate);
impl Drop for Activation {
    fn drop(&mut self) {
        unsafe {
            let _ = self.0.ShutdownObject();
        }
    }
}

pub struct EncodedFrame {
    pub annex_b: Vec<u8>,
    pub keyframe: bool,
    pub time_100ns: i64,
}

#[implement(IMFAsyncCallback)]
struct EncoderNotification(mpsc::Sender<windows::core::Result<MF_EVENT_TYPE>>);
impl IMFAsyncCallback_Impl for EncoderNotification_Impl {
    fn GetParameters(&self, _: *mut u32, _: *mut u32) -> windows::core::Result<()> {
        Err(E_NOTIMPL.into())
    }
    fn Invoke(&self, result: Ref<IMFAsyncResult>) -> windows::core::Result<()> {
        let event = || unsafe {
            let result = result.ok()?;
            let generator = result.GetState()?.cast::<IMFMediaEventGenerator>()?;
            let event = generator.EndGetEvent(result)?;
            event.GetStatus()?.ok()?;
            Ok(MF_EVENT_TYPE(event.GetType()? as i32))
        };
        let _ = self.0.send(event());
        Ok(())
    }
}

pub struct HardwareEncoder {
    transform: IMFTransform,
    events: IMFMediaEventGenerator,
    callback: IMFAsyncCallback,
    notifications: mpsc::Receiver<windows::core::Result<MF_EVENT_TYPE>>,
    input_id: u32,
    output_id: u32,
    input_requests: usize,
    frame_duration: i64,
    name: String,
    _activation: Activation,
    _manager: IMFDXGIDeviceManager,
    _mf: MediaFoundation,
}

fn candidates(
    device: &ID3D11Device,
    subtype: GUID,
    input_format: GUID,
) -> Result<Vec<IMFActivate>> {
    unsafe {
        let luid = device
            .cast::<IDXGIDevice>()?
            .GetAdapter()?
            .GetDesc()?
            .AdapterLuid;
        let mut attrs = None;
        MFCreateAttributes(&mut attrs, 1)?;
        let attrs = attrs.context("MF attributes")?;
        attrs.SetUINT64(
            &MFT_ENUM_ADAPTER_LUID,
            pair(luid.HighPart as u32, luid.LowPart),
        )?;
        let input = MFT_REGISTER_TYPE_INFO {
            guidMajorType: MFMediaType_Video,
            guidSubtype: input_format,
        };
        let output = MFT_REGISTER_TYPE_INFO {
            guidMajorType: MFMediaType_Video,
            guidSubtype: subtype,
        };
        let mut entries = ptr::null_mut();
        let mut count = 0;
        MFTEnum2(
            MFT_CATEGORY_VIDEO_ENCODER,
            MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
            if input_format == MFVideoFormat_P010 {
                None
            } else {
                Some(&input)
            },
            Some(&output),
            &attrs,
            &mut entries,
            &mut count,
        )?;
        let mut result = Vec::new();
        for i in 0..count as usize {
            if let Some(a) = (*entries.add(i)).take() {
                result.push(a);
            }
        }
        CoTaskMemFree(Some(entries.cast()));
        Ok(result)
    }
}

fn pair(hi: u32, lo: u32) -> u64 {
    ((hi as u64) << 32) | lo as u64
}

fn media_type(subtype: &GUID, width: u32, height: u32, fps: u32) -> Result<IMFMediaType> {
    unsafe {
        let ty = MFCreateMediaType()?;
        ty.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        ty.SetGUID(&MF_MT_SUBTYPE, subtype)?;
        ty.SetUINT64(&MF_MT_FRAME_SIZE, pair(width, height))?;
        ty.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
        ty.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
        ty.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
        Ok(ty)
    }
}

impl HardwareEncoder {
    /// Construct on a COM-initialized capture thread, using its actual capture adapter.
    pub fn open(
        device: &ID3D11Device,
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
    ) -> Result<Self> {
        Self::open_codec(device, MFVideoFormat_HEVC, width, height, fps, bitrate)
    }
    pub fn open_codec(
        device: &ID3D11Device,
        subtype: GUID,
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
    ) -> Result<Self> {
        Self::open_tuned(device, subtype, width, height, fps, bitrate, None)
    }
    pub fn open_tuned(
        device: &ID3D11Device,
        subtype: GUID,
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
        quality: Option<u32>,
    ) -> Result<Self> {
        Self::open_format(device, subtype, width, height, fps, bitrate, quality, false)
    }

    // Synthetic probe only. The production transport still negotiates 8-bit SDR.
    pub fn probe_p010(device: &ID3D11Device, subtype: GUID) -> Result<Self> {
        ensure!(
            subtype == MFVideoFormat_HEVC || subtype == MFVideoFormat_AV1,
            "10 bit codec"
        );
        Self::open_format(device, subtype, 1280, 720, 60, 5_000_000, None, true)
    }

    fn open_format(
        device: &ID3D11Device,
        subtype: GUID,
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
        quality: Option<u32>,
        ten_bit: bool,
    ) -> Result<Self> {
        ensure!(
            width > 0
                && height > 0
                && width % 2 == 0
                && height % 2 == 0
                && (1..=60).contains(&fps)
                && bitrate > 0,
            "Invalid hardware video configuration"
        );
        unsafe {
            MFStartup(MF_VERSION, MFSTARTUP_FULL)?;
            let mf = MediaFoundation;
            let _ = device
                .GetImmediateContext()?
                .cast::<ID3D11Multithread>()?
                .SetMultithreadProtected(true);
            let mut token = 0;
            let mut manager = None;
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
            let manager = manager.context("MF DXGI manager")?;
            manager.ResetDevice(device, token)?;
            let input_format = if ten_bit {
                MFVideoFormat_P010
            } else {
                MFVideoFormat_NV12
            };
            let input = media_type(&input_format, width, height, fps)?;
            let output = media_type(&subtype, width, height, fps)?;
            output.SetUINT32(&MF_MT_AVG_BITRATE, bitrate)?;
            if ten_bit {
                for ty in [&input, &output] {
                    ty.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT2020.0 as u32)?;
                    ty.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_2084.0 as u32)?;
                    ty.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT2020_10.0 as u32)?;
                }
            }
            if subtype == MFVideoFormat_HEVC {
                let profile = if ten_bit {
                    eAVEncH265VProfile_Main_420_10
                } else {
                    eAVEncH265VProfile_Main_420_8
                };
                output.SetUINT32(&MF_MT_MPEG2_PROFILE, profile.0 as u32)?;
            } else if subtype == MFVideoFormat_H264 {
                output.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
            }
            let mut errors = Vec::new();
            for activate in candidates(device, subtype, input_format)? {
                let activation = Activation(activate);
                let configure = || -> Result<_> {
                    let mut name = vec![
                        0;
                        activation.0.GetStringLength(&MFT_FRIENDLY_NAME_Attribute)?
                            as usize
                            + 1
                    ];
                    activation
                        .0
                        .GetString(&MFT_FRIENDLY_NAME_Attribute, &mut name, None)?;
                    let mut name = String::from_utf16_lossy(&name[..name.len() - 1]);
                    let mft: IMFTransform = activation.0.ActivateObject()?;
                    let attrs = mft.GetAttributes()?;
                    attrs.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
                    let _ = attrs.SetUINT32(&MF_LOW_LATENCY, 1);
                    ensure!(
                        attrs.GetUINT32(&MF_SA_D3D11_AWARE)? != 0,
                        "MFT lacks D3D11 input"
                    );
                    mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, manager.as_raw() as usize)?;
                    if let Ok(codec) = mft.cast::<ICodecAPI>() {
                        let _ = codec.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true));
                        let _ = codec.SetValue(&CODECAPI_AVEncCommonRealTime, &VARIANT::from(true));
                        if let Some(q) = quality {
                            // Drivers may accept unsupported settings without applying them.
                            // Report actual readback separately from the requested preset.
                            let set = |id: &GUID, value: u32| -> String {
                                if codec.SetValue(id, &VARIANT::from(value)).is_err() {
                                    return "unsupported".into();
                                }
                                codec
                                    .GetValue(id)
                                    .ok()
                                    .and_then(|v| u32::try_from(&v).ok())
                                    .map(|v| v.to_string())
                                    .unwrap_or_else(|| "unverified".into())
                            };
                            let mode = set(
                                &CODECAPI_AVEncCommonRateControlMode,
                                eAVEncCommonRateControlMode_CBR.0 as u32,
                            );
                            let speed = set(&CODECAPI_AVEncCommonQualityVsSpeed, q.min(100));
                            // Media Foundation specifies H.264 HRD in bytes. Do not
                            // guess the units of vendor-specific HEVC/AV1 transforms.
                            let buffer = if subtype == MFVideoFormat_H264 {
                                set(&CODECAPI_AVEncCommonBufferSize, bitrate.div_ceil(fps * 4))
                            } else {
                                "auto".into()
                            };
                            name.push_str(&format!(" · quality={speed} rc={mode} hrd={buffer}"));
                        } else {
                            let _ = codec.SetValue(
                                &CODECAPI_AVEncCommonQualityVsSpeed,
                                &VARIANT::from(0u32),
                            );
                        }
                        let _ = codec
                            .SetValue(&CODECAPI_AVEncMPVDefaultBPictureCount, &VARIANT::from(0u32));
                    }
                    let (mut input_id, mut output_id) = ([0], [0]);
                    match mft.GetStreamIDs(&mut input_id, &mut output_id) {
                        Err(e) if e.code() == E_NOTIMPL => (),
                        result => result?,
                    }
                    mft.SetOutputType(output_id[0], &output, 0)
                        .context("Set encoded video output type")?;
                    mft.SetInputType(input_id[0], &input, 0)
                        .context("Set video input type")?;
                    let events = mft.cast::<IMFMediaEventGenerator>()?;
                    mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
                    mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
                    Ok((mft, events, name, input_id[0], output_id[0]))
                };
                match configure() {
                    Ok((transform, events, name, input_id, output_id)) => {
                        let (tx, notifications) = mpsc::channel();
                        let callback: IMFAsyncCallback = EncoderNotification(tx).into();
                        events.BeginGetEvent(&callback, &events)?;
                        return Ok(Self {
                            transform,
                            events,
                            callback,
                            notifications,
                            input_id,
                            output_id,
                            input_requests: 0,
                            frame_duration: 10_000_000 / fps as i64,
                            name,
                            _activation: activation,
                            _manager: manager,
                            _mf: mf,
                        });
                    }
                    Err(error) => errors.push(format!("{error:#}")),
                }
            }
            bail!("No usable hardware video encoder on the capture adapter: {errors:?}")
        }
    }

    pub fn name(&self) -> &str {
        &self.name
    }
    /// Change only the active transform. Never flush or recreate it on rejection.
    pub fn set_bitrate(&self, bps: u32) -> Result<()> {
        ensure!((100_000..=100_000_000).contains(&bps), "Invalid bitrate");
        unsafe {
            self.transform
                .cast::<ICodecAPI>()?
                .SetValue(&CODECAPI_AVEncCommonMeanBitRate, &VARIANT::from(bps))?;
        }
        Ok(())
    }
    pub fn request_keyframe(&self) -> Result<()> {
        unsafe {
            self.transform
                .cast::<ICodecAPI>()?
                .SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32))?;
        }
        Ok(())
    }
    pub fn needs_input(&self) -> bool {
        self.input_requests != 0
    }

    /// Transfer an NV12 surface to the MFT. Its contents must stay immutable
    /// while the asynchronous encoder retains the sample.
    pub fn submit(&mut self, surface: ID3D11Texture2D, time_100ns: i64) -> Result<()> {
        ensure!(
            self.needs_input(),
            "Hardware encoder has not requested input"
        );
        unsafe {
            let sample = MFCreateSample()?;
            sample.AddBuffer(&MFCreateDXGISurfaceBuffer(
                &ID3D11Texture2D::IID,
                &surface,
                0,
                false,
            )?)?;
            sample.SetSampleTime(time_100ns)?;
            sample.SetSampleDuration(self.frame_duration)?;
            self.transform.ProcessInput(self.input_id, &sample, 0)?;
        }
        self.input_requests -= 1;
        Ok(())
    }

    pub fn poll(&mut self) -> Result<Vec<EncodedFrame>> {
        let mut frames = Vec::new();
        while let Ok(event) = self.notifications.try_recv() {
            if let Some(frame) = self.event(event?)? {
                frames.push(frame);
            }
        }
        Ok(frames)
    }
    pub fn wait_output(&mut self, timeout: Duration) -> Result<Option<EncodedFrame>> {
        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Ok(None);
            }
            match self.notifications.recv_timeout(remaining) {
                Ok(event) => {
                    if let Some(frame) = self.event(event?)? {
                        return Ok(Some(frame));
                    }
                }
                Err(mpsc::RecvTimeoutError::Timeout) => return Ok(None),
                Err(e) => return Err(e.into()),
            }
        }
    }
    fn event(&mut self, kind: MF_EVENT_TYPE) -> Result<Option<EncodedFrame>> {
        unsafe {
            self.events.BeginGetEvent(&self.callback, &self.events)?;
        }
        if kind == METransformNeedInput {
            self.input_requests += 1;
        }
        if kind == METransformHaveOutput {
            return Ok(Some(self.read_output()?));
        }
        Ok(None)
    }

    fn read_output(&self) -> Result<EncodedFrame> {
        unsafe {
            let info = self.transform.GetOutputStreamInfo(self.output_id)?;
            let provides_samples =
                info.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32 != 0;
            let can_provide_samples =
                info.dwFlags & MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0 as u32 != 0;
            let supplied = if provides_samples || (can_provide_samples && info.cbSize == 0) {
                None
            } else {
                let sample = MFCreateSample()?;
                sample.AddBuffer(&MFCreateAlignedMemoryBuffer(
                    info.cbSize.max(64 * 1024),
                    info.cbAlignment.saturating_sub(1),
                )?)?;
                Some(sample)
            };
            let mut out = MFT_OUTPUT_DATA_BUFFER {
                dwStreamID: self.output_id,
                pSample: ManuallyDrop::new(supplied),
                ..Default::default()
            };
            let result = self
                .transform
                .ProcessOutput(0, slice::from_mut(&mut out), &mut 0);
            let sample = ManuallyDrop::take(&mut out.pSample);
            ManuallyDrop::drop(&mut out.pEvents);
            result?;
            let sample = sample.context("Missing encoded video output sample")?;
            let time_100ns = sample.GetSampleTime()?;
            let bits = sample.ConvertToContiguousBuffer()?;
            let mut data = ptr::null_mut();
            let mut len = 0;
            bits.Lock(&mut data, None, Some(&mut len))?;
            let annex_b = if len == 0 {
                Vec::new()
            } else {
                slice::from_raw_parts(data, len as usize).to_vec()
            };
            bits.Unlock()?;
            ensure!(!annex_b.is_empty(), "Empty encoded video output sample");
            Ok(EncodedFrame {
                keyframe: sample.GetUINT32(&MFSampleExtension_CleanPoint).unwrap_or(0) != 0,
                annex_b,
                time_100ns,
            })
        }
    }
}

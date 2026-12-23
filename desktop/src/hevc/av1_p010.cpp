// D3D11 P010 -> AV1 Main, 10-bit PQ. No CUDA runtime, CPU readback of
// the source, or redistribution of a driver DLL. All calls on one worker.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <cstring>
#include <new>
#include "../../third_party/nvcodec/nvEncodeAPI.h"

namespace {
const auto codec = NV_ENC_CODEC_AV1_GUID;
const auto preset = NV_ENC_PRESET_P2_GUID;
constexpr auto tuning = NV_ENC_TUNING_INFO_ULTRA_LOW_LATENCY;
constexpr auto format = NV_ENC_BUFFER_FORMAT_YUV420_10BIT;
#define NV_CHECK(expr) do { const auto rc = (expr); if (rc != NV_ENC_SUCCESS) return int(rc); } while (0)
struct Encoder {
    HMODULE lib = nullptr;
    NV_ENCODE_API_FUNCTION_LIST api{};
    void* session = nullptr;
    NV_ENC_OUTPUT_PTR output = nullptr;
    NV_ENC_REGISTERED_PTR registered = nullptr;
    NV_ENC_CONFIG enc_config{};
    NV_ENC_INITIALIZE_PARAMS init_params{};
    uint32_t w, h, bitrate = 0, index = 0;

    ~Encoder() {
        if (registered) api.nvEncUnregisterResource(session, registered);
        if (output) api.nvEncDestroyBitstreamBuffer(session, output);
        if (session) api.nvEncDestroyEncoder(session);
        if (lib) FreeLibrary(lib);
    }
    int init(ID3D11Device* dev, ID3D11Texture2D* input, uint32_t fps, uint32_t bitrate, bool hevc=false) {
        const auto codec = hevc ? NV_ENC_CODEC_HEVC_GUID : NV_ENC_CODEC_AV1_GUID;
        D3D11_TEXTURE2D_DESC desc{};
        input->GetDesc(&desc);
        if (desc.Format != DXGI_FORMAT_P010 || desc.ArraySize != 1 || desc.MipLevels != 1 ||
            !fps || !bitrate) return -1;
        w = desc.Width;
        h = desc.Height;
        lib = LoadLibraryExW(L"nvEncodeAPI64.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!lib) return -2;
        auto create = reinterpret_cast<decltype(&NvEncodeAPICreateInstance)>(
            GetProcAddress(lib, "NvEncodeAPICreateInstance"));
        if (!create) return -3;
        api.version = NV_ENCODE_API_FUNCTION_LIST_VER;
        NV_CHECK(create(&api));
        NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS open{};
        open.version = NV_ENC_OPEN_ENCODE_SESSION_EX_PARAMS_VER;
        open.apiVersion = NVENCAPI_VERSION;
        open.device = dev;
        open.deviceType = NV_ENC_DEVICE_TYPE_DIRECTX;
        NV_CHECK(api.nvEncOpenEncodeSessionEx(&open, &session));

        NV_ENC_PRESET_CONFIG cfg{};
        cfg.version = NV_ENC_PRESET_CONFIG_VER;
        cfg.presetCfg.version = NV_ENC_CONFIG_VER;
        NV_CHECK(api.nvEncGetEncodePresetConfigEx(session,codec,preset,tuning,&cfg));
        auto& config = cfg.presetCfg;
        config.profileGUID = hevc ? NV_ENC_HEVC_PROFILE_MAIN10_GUID : NV_ENC_AV1_PROFILE_MAIN_GUID;
        config.frameIntervalP = 1;
        config.gopLength = fps * 2;
        auto& rc = config.rcParams;
        rc.rateControlMode = NV_ENC_PARAMS_RC_CBR;
        rc.averageBitRate = rc.maxBitRate = bitrate;
        rc.enableLookahead = 0;
        rc.lookaheadDepth = 0;
        rc.zeroReorderDelay = 1;
        if (hevc) {
            auto& h = config.encodeCodecConfig.hevcConfig;
            h.chromaFormatIDC = 1;
            h.inputBitDepth = h.outputBitDepth = NV_ENC_BIT_DEPTH_10;
            h.repeatSPSPPS = 1;
            h.idrPeriod = config.gopLength;
            auto& vui = h.hevcVUIParameters;
            vui.videoSignalTypePresentFlag = vui.colourDescriptionPresentFlag = 1;
            vui.videoFullRangeFlag = 0;
            vui.colourPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT2020;
            vui.transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_SMPTE2084;
            vui.colourMatrix = NV_ENC_VUI_MATRIX_COEFFS_BT2020_NCL;
        } else {
        auto& av1 = config.encodeCodecConfig.av1Config;
        av1.chromaFormatIDC = 1;
        av1.inputBitDepth = av1.outputBitDepth = NV_ENC_BIT_DEPTH_10;
        av1.repeatSeqHdr = 1;
        av1.idrPeriod = config.gopLength;
        av1.colorPrimaries = NV_ENC_VUI_COLOR_PRIMARIES_BT2020;
        av1.transferCharacteristics = NV_ENC_VUI_TRANSFER_CHARACTERISTIC_SMPTE2084;
        av1.matrixCoefficients = NV_ENC_VUI_MATRIX_COEFFS_BT2020_NCL;
        av1.colorRange = 0;
        }
        NV_ENC_INITIALIZE_PARAMS init{};
        init.version = NV_ENC_INITIALIZE_PARAMS_VER;
        init.encodeGUID = codec;
        init.presetGUID = preset;
        init.tuningInfo = tuning;
        init.encodeWidth = init.darWidth = w;
        init.encodeHeight = init.darHeight = h;
        init.frameRateNum = fps;
        init.frameRateDen = 1;
        init.enablePTD = 1;
        init.encodeConfig = &config;
        NV_CHECK(api.nvEncInitializeEncoder(session, &init));
        enc_config = config;
        init_params = init;
        init_params.encodeConfig = nullptr;
        this->bitrate = bitrate;
        NV_ENC_CREATE_BITSTREAM_BUFFER buf{};
        buf.version = NV_ENC_CREATE_BITSTREAM_BUFFER_VER;
        NV_CHECK(api.nvEncCreateBitstreamBuffer(session, &buf));
        output = buf.bitstreamBuffer;
        NV_ENC_REGISTER_RESOURCE reg{};
        reg.version = NV_ENC_REGISTER_RESOURCE_VER;
        reg.resourceType = NV_ENC_INPUT_RESOURCE_TYPE_DIRECTX;
        reg.resourceToRegister = input;
        reg.width = w;
        reg.height = h;
        reg.bufferFormat = format;
        reg.bufferUsage = NV_ENC_INPUT_IMAGE;
        NV_CHECK(api.nvEncRegisterResource(session, &reg));
        registered = reg.registeredResource;
        return 0;
    }
    int set_bitrate(uint32_t next_bps) {
        if (!session || !next_bps) return -1;
        if (next_bps == bitrate) return 0;
        if (!api.nvEncReconfigureEncoder) return int(NV_ENC_ERR_UNSUPPORTED_PARAM);
        NV_ENC_CONFIG cfg = enc_config;
        cfg.version = NV_ENC_CONFIG_VER;
        cfg.rcParams.averageBitRate = cfg.rcParams.maxBitRate = next_bps;
        NV_ENC_INITIALIZE_PARAMS init = init_params;
        init.version = NV_ENC_INITIALIZE_PARAMS_VER;
        init.encodeConfig = &cfg;
        NV_ENC_RECONFIGURE_PARAMS reinit{};
        reinit.version = NV_ENC_RECONFIGURE_PARAMS_VER;
        reinit.reInitEncodeParams = init;
        reinit.resetEncoder = 0;
        reinit.forceIDR = 0;
        const auto rc = api.nvEncReconfigureEncoder(session, &reinit);
        if (rc == NV_ENC_SUCCESS) {
            enc_config = cfg;
            bitrate = next_bps;
        }
        return int(rc);
    }
    // The caller may update the same texture again only after lock/unmap.
    int encode(uint8_t* bytes, uint32_t capacity, uint32_t* length, bool force=false, uint32_t* key=nullptr) {
        NV_ENC_MAP_INPUT_RESOURCE map{};
        map.version = NV_ENC_MAP_INPUT_RESOURCE_VER;
        map.registeredResource = registered;
        NV_CHECK(api.nvEncMapInputResource(session, &map));
        NV_ENC_PIC_PARAMS pic{};
        pic.version = NV_ENC_PIC_PARAMS_VER;
        pic.inputBuffer = map.mappedResource;
        pic.bufferFmt = format;
        pic.inputWidth = w;
        pic.inputHeight = h;
        pic.pictureStruct = NV_ENC_PIC_STRUCT_FRAME;
        pic.outputBitstream = output;
        pic.inputTimeStamp = index++;
        if (force || !pic.inputTimeStamp) pic.encodePicFlags = NV_ENC_PIC_FLAG_FORCEIDR | NV_ENC_PIC_FLAG_OUTPUT_SPSPPS;
        auto status = api.nvEncEncodePicture(session, &pic);
        if (status == NV_ENC_SUCCESS) {
            NV_ENC_LOCK_BITSTREAM lock{};
            lock.version = NV_ENC_LOCK_BITSTREAM_VER;
            lock.outputBitstream = output;
            status = api.nvEncLockBitstream(session, &lock);
            if (status == NV_ENC_SUCCESS) {
                if(key)*key = lock.pictureType == NV_ENC_PIC_TYPE_IDR || lock.pictureType == NV_ENC_PIC_TYPE_I;
                auto n = lock.bitstreamSizeInBytes;
                if (n && n <= capacity) {
                    std::memcpy(bytes, lock.bitstreamBufferPtr, n);
                    *length = n;
                }
                status = api.nvEncUnlockBitstream(session, output);
            }
        }
        NV_CHECK(api.nvEncUnmapInputResource(session, map.mappedResource));
        if (status != NV_ENC_SUCCESS) return int(status);
        return *length ? 0 : -4;
    }
};
}

extern "C" int syncstage_av1_p010(ID3D11Device* dev, ID3D11Texture2D* texture,
    uint8_t* bytes, uint32_t capacity, uint32_t* length) {
    Encoder encoder;
    *length = 0;
    const int rc = encoder.init(dev, texture, 60, 5000000);
    if (rc) return rc;
    return encoder.encode(bytes, capacity, length);
}

extern "C" void* syncstage_pq_open(ID3D11Device* d, ID3D11Texture2D* t,
    uint32_t fps, uint32_t rate, uint32_t hevc) {
    auto e = new (std::nothrow) Encoder;
    if (!e || e->init(d,t,fps,rate,hevc!=0)) {delete e;return nullptr;}
    return e;
}
extern "C" int syncstage_pq_encode(void* ptr, uint8_t* data, uint32_t cap, uint32_t* n, uint32_t force, uint32_t* key) {
    return static_cast<Encoder*>(ptr)->encode(data,cap,n,force!=0,key);
}
extern "C" int syncstage_pq_bitrate(void* ptr, uint32_t rate) {
    return static_cast<Encoder*>(ptr)->set_bitrate(rate);
}
extern "C" void syncstage_pq_close(void* ptr) {delete static_cast<Encoder*>(ptr);}

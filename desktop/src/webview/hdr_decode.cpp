// Isolated low-latency Media Foundation decoder. Only the parent duplicates
// the mapping into this process. No file names, network or device handles in JS.
#include <windows.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mferror.h>
#include <mftransform.h>
#include <strmif.h>
#include <codecapi.h>
#include <d3d11.h>
#include <d3d10.h>
#include <wrl.h>
#include <cstring>
#include <cstdint>
#include <memory>
#include "p010_share.h"

extern "C" int syncstage_share_p010(ID3D11Device* dev, ID3D11DeviceContext* ctx){
    return p010::verify(dev,ctx)?1:0;
}

namespace {
using Microsoft::WRL::ComPtr;
constexpr DWORD maxPacket = 2 * 1024 * 1024;
#define CHECK(call) do { if (FAILED(call)) return false; } while (0)
bool io(bool write, void* bytes, DWORD size) {
    auto pipe = GetStdHandle(write ? STD_OUTPUT_HANDLE : STD_INPUT_HANDLE);
    while (size) {
        DWORD n = 0;
        bool ok = write ? WriteFile(pipe, bytes, size, &n, nullptr)
                        : ReadFile(pipe, bytes, size, &n, nullptr);
        if (!ok || !n) return false;
        size -= n;
        bytes = static_cast<BYTE*>(bytes) + n;
    }
    return true;
}
struct Config { uint64_t mapping; UINT w, h, codec, reserved; };
static_assert(sizeof(Config)==24);

struct Decoder {
    Config cfg{};
    ComPtr<ID3D11Device> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<IMFDXGIDeviceManager> manager;
    ComPtr<IMFTransform> mft;
    ComPtr<ID3D11Texture2D> staging;
    std::unique_ptr<p010::Link> link;
    bool checked=false;
    UINT pitchHeight=0, pitchWidth=0, transfer=0, range=0;
    LONGLONG pts=0;
    bool outputType(bool initial) {
        for (DWORD i=0; i<64; ++i) {
            ComPtr<IMFMediaType> t;
            if (FAILED(mft->GetOutputAvailableType(0,i,&t))) break;
            GUID fmt{};
            CHECK(t->GetGUID(MF_MT_SUBTYPE,&fmt));
            if (fmt!=MFVideoFormat_P010) continue;
            UINT32 primaries=0;
            transfer=range=0;
            t->GetUINT32(MF_MT_TRANSFER_FUNCTION,&transfer);
            t->GetUINT32(MF_MT_VIDEO_PRIMARIES,&primaries);
            t->GetUINT32(MF_MT_VIDEO_NOMINAL_RANGE,&range);
            if (primaries!=MFVideoPrimaries_BT2020) transfer=0;
            CHECK(mft->SetOutputType(0,t.Get(),0));
            return true;
        }
        // The HEVC extension can advertise only NV12 until it sees the SPS.
        if (!initial) return false;
        ComPtr<IMFMediaType> first;
        CHECK(mft->GetOutputAvailableType(0,0,&first));
        CHECK(mft->SetOutputType(0,first.Get(),0));
        return true;
    }
    bool init() {
        MFT_REGISTER_TYPE_INFO spec={MFMediaType_Video,cfg.codec==1?MFVideoFormat_AV1:MFVideoFormat_HEVC};
        IMFActivate** list=nullptr;
        UINT n=0;
        CHECK(MFTEnumEx(MFT_CATEGORY_VIDEO_DECODER,MFT_ENUM_FLAG_SYNCMFT|
            MFT_ENUM_FLAG_LOCALMFT|MFT_ENUM_FLAG_SORTANDFILTER,&spec,nullptr,&list,&n));
        for(UINT i=0;i<n;++i) {
            if(!mft) list[i]->ActivateObject(IID_PPV_ARGS(&mft));
            list[i]->Release();
        }
        CoTaskMemFree(list);
        if(!mft) return false;
        CHECK(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,
            D3D11_CREATE_DEVICE_VIDEO_SUPPORT|D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr,0,D3D11_SDK_VERSION,&dev,nullptr,&ctx));
        ComPtr<ID3D10Multithread> mt;
        CHECK(dev.As(&mt));
        mt->SetMultithreadProtected(TRUE);
        UINT token;
        CHECK(MFCreateDXGIDeviceManager(&token,&manager));
        CHECK(manager->ResetDevice(dev.Get(),token));
        CHECK(mft->ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER,reinterpret_cast<ULONG_PTR>(manager.Get())));
        ComPtr<IMFAttributes> attrs;
        if(SUCCEEDED(mft->GetAttributes(&attrs))) attrs->SetUINT32(MF_LOW_LATENCY,1);
        ComPtr<ICodecAPI> api;
        if(SUCCEEDED(mft.As(&api))) {
            VARIANT v={}; v.vt=VT_BOOL; v.boolVal=VARIANT_TRUE;
            api->SetValue(&CODECAPI_AVLowLatencyMode,&v);
        }
        ComPtr<IMFMediaType> type;
        CHECK(MFCreateMediaType(&type));
        CHECK(type->SetGUID(MF_MT_MAJOR_TYPE,MFMediaType_Video));
        CHECK(type->SetGUID(MF_MT_SUBTYPE,spec.guidSubtype));
        CHECK(MFSetAttributeSize(type.Get(),MF_MT_FRAME_SIZE,cfg.w,cfg.h));
        CHECK(MFSetAttributeRatio(type.Get(),MF_MT_FRAME_RATE,60,1));
        CHECK(type->SetUINT32(MF_MT_INTERLACE_MODE,MFVideoInterlace_Progressive));
        CHECK(mft->SetInputType(0,type.Get(),0));
        if(!outputType(true))return false;
        CHECK(mft->ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING,0));
        CHECK(mft->ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM,0));
        return true;
    }
    bool extract(IMFSample* sample, BYTE* shared) {
        if(transfer!=MFVideoTransFunc_2084 && transfer!=MFVideoTransFunc_HLG) return false;
        ComPtr<IMFMediaBuffer> buf;
        CHECK(sample->GetBufferByIndex(0,&buf));
        ComPtr<IMFDXGIBuffer> gpu;
        CHECK(buf.As(&gpu));
        ComPtr<ID3D11Texture2D> texture;
        CHECK(gpu->GetResource(IID_PPV_ARGS(&texture)));
        UINT index;
        CHECK(gpu->GetSubresourceIndex(&index));
        D3D11_TEXTURE2D_DESC d{};
        texture->GetDesc(&d);
        if(d.Format!=DXGI_FORMAT_P010 || d.Width<cfg.w || d.Height<cfg.h ||
           d.Width>=cfg.w+128 || d.Height>=cfg.h+128 || d.MipLevels!=1 || index>=d.ArraySize) return false;
        if(!staging || pitchWidth!=d.Width || pitchHeight!=d.Height) {
            d.ArraySize=1;d.Usage=D3D11_USAGE_STAGING;d.BindFlags=d.MiscFlags=0;
            d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
            staging.Reset();
            CHECK(dev->CreateTexture2D(&d,nullptr,&staging));
            pitchWidth=d.Width; pitchHeight=d.Height;
            link.reset();
            wchar_t flag[2]{};
            if(!checked && GetEnvironmentVariableW(L"SYNCSTAGE_HDR_SHARE_LAB",flag,2)==1 &&
                flag[0]==L'1' && p010::verify(dev.Get(),ctx.Get())){
                auto candidate=std::make_unique<p010::Link>();
                if(candidate->open(dev.Get(),d))link=std::move(candidate);
            }
            checked=true;
        }
        D3D11_MAPPED_SUBRESOURCE mapped{};
        if(link && (!link->copy(ctx.Get(),texture.Get(),index) ||
            FAILED(link->sinkCtx->Map(link->stage.Get(),0,D3D11_MAP_READ,0,&mapped))))link.reset();
        if(!link){
            ctx->CopySubresourceRegion(staging.Get(),0,0,0,0,texture.Get(),index,nullptr);
            CHECK(ctx->Map(staging.Get(),0,D3D11_MAP_READ,0,&mapped));
        }
        const UINT w=cfg.w,h=cfg.h;
        auto y=reinterpret_cast<uint16_t*>(shared+maxPacket+16);
        auto u=y+w*h;
        auto v=u+w*h/4;
        const auto src=static_cast<const BYTE*>(mapped.pData);
        for(UINT j=0;j<h;j++){
            const auto row=reinterpret_cast<const uint16_t*>(src+j*mapped.RowPitch);
            for(UINT i=0;i<w;i++)y[j*w+i]=row[i]>>6;
        }
        // P010 UV starts after the aligned surface, not after the visible crop.
        for(UINT j=0;j<h/2;j++){
            const auto row=reinterpret_cast<const uint16_t*>(src+(j+d.Height)*mapped.RowPitch);
            for(UINT i=0;i<w/2;i++){
                u[j*w/2+i]=row[i*2]>>6;
                v[j*w/2+i]=row[i*2+1]>>6;
            }
        }
        if(link) link->sinkCtx->Unmap(link->stage.Get(),0);
        else ctx->Unmap(staging.Get(),0);
        shared[7]=link?1:0;
        shared[4]=transfer==MFVideoTransFunc_HLG?2:1;
        shared[5]=range==MFNominalRange_0_255?1:0;
        return true;
    }
    bool run(BYTE* shared, bool key) {
        DWORD size;
        std::memcpy(&size,shared,4);
        if(!size || size>maxPacket)return false;
        ComPtr<IMFSample> input;
        ComPtr<IMFMediaBuffer> bytes;
        CHECK(MFCreateSample(&input));
        CHECK(MFCreateMemoryBuffer(size,&bytes));
        BYTE* data;
        CHECK(bytes->Lock(&data,nullptr,nullptr));
        std::memcpy(data,shared+16,size);
        CHECK(bytes->Unlock());
        CHECK(bytes->SetCurrentLength(size));
        CHECK(input->AddBuffer(bytes.Get()));
        CHECK(input->SetSampleTime(pts));
        CHECK(input->SetSampleDuration(166667));
        if(key)CHECK(input->SetUINT32(MFSampleExtension_CleanPoint,1));
        CHECK(mft->ProcessInput(0,input.Get(),0));
        for(int attempt=0;attempt<3;attempt++){
            MFT_OUTPUT_DATA_BUFFER out{};
            DWORD flags=0;
            HRESULT hr=mft->ProcessOutput(0,1,&out,&flags);
            ComPtr<IMFSample> sample;
            sample.Attach(out.pSample);
            if(out.pEvents)out.pEvents->Release();
            if(hr==MF_E_TRANSFORM_STREAM_CHANGE && outputType(false))continue;
            if(FAILED(hr)||!sample)return false;
            LONGLONG stamp;
            CHECK(sample->GetSampleTime(&stamp));
            if(stamp!=pts)return false;
            pts+=166667;
            return extract(sample.Get(),shared);
        }
        return false;
    }
};
bool work(){
    Decoder d;
    if(!io(false,&d.cfg,sizeof(d.cfg)))return false;
    const auto& c=d.cfg;
    if(c.codec<1 || c.codec>2 || c.w<128 || c.h<128 || c.w>2560 || c.h>2560 ||
       c.w*c.h>3686400 || (c.w|c.h)&1)return false;
    auto base=static_cast<BYTE*>(MapViewOfFile(reinterpret_cast<HANDLE>(c.mapping),
        FILE_MAP_READ|FILE_MAP_WRITE,0,0,maxPacket+16+3*c.w*c.h));
    if(!base||!d.init())return false;
    BYTE ack=0,cmd;
    while(io(true,&ack,1)&&io(false,&cmd,1)){
        if((cmd!=1&&cmd!=2)||!d.run(base,cmd==1))return false;
    }
    UnmapViewOfFile(base);
    return true;
}
}
// Used only by the local, opt-in D3D11 integration test. Feed the real
// decoder an encoded keyframe in the normal mailbox layout.
extern "C" int syncstage_pq_decode_test(BYTE* bytes, UINT codec){
    if(FAILED(CoInitializeEx(nullptr,COINIT_MULTITHREADED)))return 1;
    const bool started=SUCCEEDED(MFStartup(MF_VERSION));
    bool ok=false;
    if(started){
        Decoder d;
        d.cfg={0,1280,720,codec,0};
        ok=d.init() && d.run(bytes,true);
    }
    if(started)MFShutdown();
    CoUninitialize();
    return ok?0:3;
}
extern "C" int syncstage_hdr_decode(){
    if(FAILED(CoInitializeEx(nullptr,COINIT_MULTITHREADED)))return 1;
    if(FAILED(MFStartup(MF_VERSION)))return 2;
    bool ok=work();
    MFShutdown();
    CoUninitialize();
    return ok?0:3;
}

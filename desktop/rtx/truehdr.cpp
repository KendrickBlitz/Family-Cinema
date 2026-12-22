// Optional standalone D3D11 TrueHDR worker. Uses the same one-in-flight
// handshake as VSR but never sends HDR through WebView2's NV12 texture bridge.
#define NOMINMAX
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_4.h>
#include <wrl/client.h>
#include <DirectXPackedVector.h>
#include <nvsdk_ngx.h>
#include <nvsdk_ngx_helpers_truehdr.h>
#include <cstdio>
#include <cstdint>
#include <vector>
#include <cstring>
#include <cmath>

using Microsoft::WRL::ComPtr;

struct TrueHdr {
    ComPtr<IDXGIAdapter3> adapter;
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3D11Texture2D> input, output, readback;
    NVSDK_NGX_Parameter* params = nullptr;
    NVSDK_NGX_Handle* feature = nullptr;
    bool initialized = false;
    UINT width, height, peak, middle;
    ~TrueHdr() {
        if (feature) NVSDK_NGX_D3D11_ReleaseFeature(feature);
        if (params) NVSDK_NGX_D3D11_DestroyParameters(params);
        if (initialized) NVSDK_NGX_D3D11_Shutdown1(device.Get());
    }

    unsigned long long localBytes() const {
        DXGI_QUERY_VIDEO_MEMORY_INFO info{};
        if (adapter) adapter->QueryVideoMemoryInfo(0, DXGI_MEMORY_SEGMENT_GROUP_LOCAL, &info);
        return info.CurrentUsage;
    }

    int init(UINT w, UINT h, UINT maxNits, UINT gray) {
        if (w<128 || h<128 || w>2560 || h>2560 || w*h>2073600 ||
            maxNits<400 || maxNits>2000 || gray<10 || gray>100) return 1;
        width=w; height=h; peak=maxNits; middle=gray;
        ComPtr<IDXGIFactory1> factory;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory)))) return 2;
        for (UINT index=0; ; ++index) {
            ComPtr<IDXGIAdapter1> gpu;
            if (FAILED(factory->EnumAdapters1(index,&gpu))) return 3;
            DXGI_ADAPTER_DESC1 desc{};
            if (FAILED(gpu->GetDesc1(&desc)) || desc.VendorId!=0x10de) continue;
            if (SUCCEEDED(D3D11CreateDevice(gpu.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,0,nullptr,0,
                                             D3D11_SDK_VERSION,&device,nullptr,&ctx))) {
                gpu.As(&adapter);
                break;
            }
        }
        wchar_t temp[MAX_PATH]{};
        auto count=GetTempPathW(MAX_PATH,temp);
        if (!count || count>=MAX_PATH ||
            NVSDK_NGX_FAILED(NVSDK_NGX_D3D11_Init(0,temp,device.Get()))) return 4;
        initialized=true;
        if (NVSDK_NGX_FAILED(NVSDK_NGX_D3D11_GetCapabilityParameters(&params))) return 5;
        int available=0;
        if (NVSDK_NGX_FAILED(params->Get(NVSDK_NGX_Parameter_TrueHDR_Available,&available)) || !available)
            return 6;
        NVSDK_NGX_Feature_Create_Params create{};
        if (NVSDK_NGX_FAILED(NGX_D3D11_CREATE_TRUEHDR_EXT(ctx.Get(),&feature,params,&create))) return 7;
        D3D11_TEXTURE2D_DESC d{};
        d.Width=w; d.Height=h; d.SampleDesc.Count=d.MipLevels=d.ArraySize=1;
        d.Format=DXGI_FORMAT_R8G8B8A8_UNORM;
        d.BindFlags=D3D11_BIND_SHADER_RESOURCE|D3D11_BIND_RENDER_TARGET;
        if (FAILED(device->CreateTexture2D(&d,nullptr,&input))) return 8;
        d.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;
        d.BindFlags|=D3D11_BIND_UNORDERED_ACCESS;
        if (FAILED(device->CreateTexture2D(&d,nullptr,&output))) return 9;
        d.BindFlags=0; d.Usage=D3D11_USAGE_STAGING; d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
        return FAILED(device->CreateTexture2D(&d,nullptr,&readback)) ? 10 : 0;
    }

    int frame(uint8_t* data) {
        ctx->UpdateSubresource(input.Get(),0,nullptr,data,width*4,0);
        NVSDK_NGX_D3D11_TRUEHDR_Eval_Params eval{};
        eval.pInput=input.Get(); eval.pOutput=output.Get();
        eval.InputSubrectBR={width,height}; eval.OutputSubrectBR={width,height};
        eval.Contrast=100; eval.Saturation=100;
        eval.MiddleGray=middle; eval.MaxLuminance=peak;
        if (NVSDK_NGX_FAILED(NGX_D3D11_EVALUATE_TRUEHDR_EXT(ctx.Get(),feature,params,&eval))) return 11;
        ctx->CopyResource(readback.Get(),output.Get());
        D3D11_MAPPED_SUBRESOURCE map{};
        if (FAILED(ctx->Map(readback.Get(),0,D3D11_MAP_READ,0,&map))) return 12;
        auto src=static_cast<const uint8_t*>(map.pData);
        auto dst=data+size_t(width)*height*4;
        for (UINT y=0;y<height;++y) memcpy(dst+y*width*8,src+y*map.RowPitch,width*8);
        ctx->Unmap(readback.Get(),0);
        return 0;
    }
};

static int probe() {
    constexpr UINT w=640, h=360;
    TrueHdr hdr;
    if (int rc=hdr.init(w,h,500,50)) return rc;
    std::vector<uint32_t> data(w*h*3);
    for (UINT i=0;i<w*h;i++) data[i]=0xff000000u|((i%w)*4/w*85u)*0x010101u;
    if (int rc=hdr.frame(reinterpret_cast<uint8_t*>(data.data()))) return rc;
    auto pixels=reinterpret_cast<uint16_t*>(data.data()+w*h);
    float last=-1;
    for (UINT x=w/8;x<w;x+=w/4) {
        float nits=80*DirectX::PackedVector::XMConvertHalfToFloat(pixels[4*(w*h/2+x)]);
        std::fprintf(stderr,"%.3f ",nits);
        if (!std::isfinite(nits) || nits<=last || nits>550) return 13;
        last=nits;
    }
    if (last<203) return 14;
    std::puts("SyncStage-TrueHDR-OK");
    return 0;
}

int main(int argc,char** argv) {
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_APPLICATION_DIR);
    if (argc==2 && !std::strcmp(argv[1],"--self-test")) return probe();
    bool report=argc==2 && !std::strcmp(argv[1],"--report-memory");
    auto in=GetStdHandle(STD_INPUT_HANDLE), out=GetStdHandle(STD_OUTPUT_HANDLE);
    struct Config { uint64_t mapping; UINT w,h,peak,gray; } config{};
    DWORD n=0;
    if (!ReadFile(in,&config,sizeof(config),&n,nullptr) || n!=sizeof(config)) return 15;
    const auto [mapping,w,h,peak,gray]=config;
    TrueHdr hdr;
    uint8_t status=static_cast<uint8_t>(hdr.init(w,h,peak,gray));
    auto handle=reinterpret_cast<HANDLE>(mapping);
    auto data=status?nullptr:static_cast<uint8_t*>(MapViewOfFile(handle,FILE_MAP_WRITE,0,0,w*h*12));
    if (mapping) CloseHandle(handle);
    if (!status && !data) status=16;
    unsigned long long high=0;
    while (WriteFile(out,&status,1,&n,nullptr) && n==1 && !status) {
        uint8_t request;
        if (!ReadFile(in,&request,1,&n,nullptr) || n!=1 || request!=1) break;
        status=static_cast<uint8_t>(hdr.frame(data));
        if (report) high=(std::max)(high,hdr.localBytes());
    }
    if (report) std::fprintf(stderr,"peak_local_bytes=%llu\n",high);
    if (data) UnmapViewOfFile(data);
    return status;
}

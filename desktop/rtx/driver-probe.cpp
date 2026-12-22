// SyncStage driver worker. Standalone builds are for measuring raw output. No NGX headers, libraries, or SDK binaries.
// Implements the isolated test worker ABI for comparison with the SDK.
// NVIDIA D3D11 VP extension identifiers documented by Chromium and VLC.
// Do not consider S_OK proof that the driver has processed a frame.
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_6.h>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <vector>
#include <DirectXPackedVector.h>
#include <cmath>
#include "../texture-io.h"
using Microsoft::WRL::ComPtr;
static constexpr GUID vsr={0xd43ce1b3,0x1f4b,0x48ac,{0xba,0xee,0xc3,0xc2,0x53,0x75,0xe6,0xf7}};
static constexpr GUID hdr={0xfdd62bb4,0x620b,0x4fd7,{0x9a,0xb3,0x1e,0x59,0xd0,0xd5,0x44,0xb3}};
#define CHECK(call) do{HRESULT hr_=(call); if(FAILED(hr_)){fprintf(stderr,"line %d error %08lx\n",__LINE__,hr_);return __LINE__%240+1;}}while(0)

struct Probe{
    sr::IO io, upload; // NV12 conversion caches the source geometry.
    ComPtr<IDXGIAdapter3> adapter;
    ComPtr<ID3D11VideoDevice> video;
    ComPtr<ID3D11VideoContext1> vc;
    ComPtr<ID3D11VideoProcessorEnumerator> formats;
    ComPtr<ID3D11VideoProcessor> vp;
    ComPtr<ID3D11Texture2D> src, yuv, target, out, readback;
    ComPtr<ID3D11VideoProcessorInputView> iv;
    ComPtr<ID3D11VideoProcessorOutputView> ov;
    ComPtr<ID3D11ShaderResourceView> srv;
    ComPtr<ID3D11RenderTargetView> rtv;
    ComPtr<ID3D11PixelShader> decode;
    UINT w,h,x,y,frame=0;
    bool high;
    int init(UINT iw,UINT ih,UINT ow,UINT oh,bool isHdr,bool enable,bool shared){
        w=iw;h=ih;x=ow;y=oh;high=isHdr;
        if(w<128||h<128||x<w||y<h||x>4096||y>4096||x*y>8294400||(w|h)&1)return 2;
        ComPtr<IDXGIFactory1> factory;
        CHECK(CreateDXGIFactory1(IID_PPV_ARGS(&factory)));
        ComPtr<ID3D11Device> d;
        for(UINT i=0;!d;i++){
            ComPtr<IDXGIAdapter1> gpu;
            CHECK(factory->EnumAdapters1(i,&gpu));
            DXGI_ADAPTER_DESC1 info{};
            CHECK(gpu->GetDesc1(&info));
            if(info.VendorId!=0x10de)continue;
            CHECK(gpu.As(&adapter));
            CHECK(D3D11CreateDevice(gpu.Get(),D3D_DRIVER_TYPE_UNKNOWN,nullptr,D3D11_CREATE_DEVICE_VIDEO_SUPPORT|D3D11_CREATE_DEVICE_BGRA_SUPPORT,
                 nullptr,0,D3D11_SDK_VERSION,&d,nullptr,nullptr));
        }
        if(!io.init(d.Get())||!upload.init(d.Get()))return 3;
        CHECK(d.As(&video));CHECK(io.ctx.As(&vc));
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC c{};
        c.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
        c.InputFrameRate=c.OutputFrameRate={60,1};
        c.InputWidth=w;c.InputHeight=h;c.OutputWidth=x;c.OutputHeight=y;
        CHECK(video->CreateVideoProcessorEnumerator(&c,&formats));
        CHECK(video->CreateVideoProcessor(formats.Get(),0,&vp));
        D3D11_TEXTURE2D_DESC t{};
        t.Width=w;t.Height=h;t.MipLevels=t.ArraySize=t.SampleDesc.Count=1;
        t.Format=DXGI_FORMAT_R8G8B8A8_UNORM;
        t.BindFlags=D3D11_BIND_RENDER_TARGET|D3D11_BIND_SHADER_RESOURCE;
        CHECK(d->CreateTexture2D(&t,nullptr,&src));
        t.Format=DXGI_FORMAT_NV12;
        CHECK(d->CreateTexture2D(&t,nullptr,&yuv));
        t.Width=x;t.Height=y;
        t.Format=high?DXGI_FORMAT_R10G10B10A2_UNORM:DXGI_FORMAT_B8G8R8A8_UNORM;
        CHECK(d->CreateTexture2D(&t,nullptr,&target));
        t.Format=high?DXGI_FORMAT_R16G16B16A16_FLOAT:DXGI_FORMAT_R8G8B8A8_UNORM;
        CHECK(d->CreateTexture2D(&t,nullptr,&out));
        if(!shared){
            t.BindFlags=0;t.Usage=D3D11_USAGE_STAGING;t.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
            CHECK(d->CreateTexture2D(&t,nullptr,&readback));
        }
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC in{};in.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC dest{};dest.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
        CHECK(video->CreateVideoProcessorInputView(yuv.Get(),formats.Get(),&in,&iv));
        CHECK(video->CreateVideoProcessorOutputView(target.Get(),formats.Get(),&dest,&ov));
        vc->VideoProcessorSetStreamFrameFormat(vp.Get(),0,D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE);
        vc->VideoProcessorSetStreamAutoProcessingMode(vp.Get(),0,FALSE);
        vc->VideoProcessorSetStreamColorSpace1(vp.Get(),0,DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P601);
        vc->VideoProcessorSetOutputColorSpace1(vp.Get(),high?DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020:DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
        RECT r{0,0,(LONG)x,(LONG)y};
        vc->VideoProcessorSetStreamDestRect(vp.Get(),0,TRUE,&r);
        vc->VideoProcessorSetOutputTargetRect(vp.Get(),TRUE,&r);
        r.right=w;r.bottom=h;vc->VideoProcessorSetStreamSourceRect(vp.Get(),0,TRUE,&r);
        UINT supported=0;const GUID* feature=high?&hdr:&vsr;
        const HRESULT get=vc->VideoProcessorGetStreamExtension(vp.Get(),0,feature,sizeof(supported),&supported);
        UINT args[]={high?4u:1u,high?3u:2u,enable?1u:0u};
        const HRESULT set=vc->VideoProcessorSetStreamExtension(vp.Get(),0,feature,sizeof(args),args);
        fprintf(stderr,"feature=%s requested=%u get=%08lx caps=%08x set=%08lx\n",high?"HDR":"VSR",args[2],get,supported,set);
        if(enable&&FAILED(set))return 4;
        if(!high)return 0;
        // Convert the PQ video processor result to the SDK worker's 80-nit scRGB units.
        const char shader[]=R"(
        Texture2D<float4> tex:register(t0);
        float4 main(float4 pos:SV_Position):SV_Target{
            float3 e=pow(tex.Load(int3(pos.xy,0)).rgb,32.0/2523.0);
            float3 l=125*pow(max(0,e-3424.0/4096)/(2413.0/128-e*2392.0/128),16384.0/2610);
            return float4(mul(float3x3(1.66049,-.58764,-.07285,-.12455,1.13290,-.00835,-.01815,-.10058,1.11873),l),1);
        })";
        ComPtr<ID3DBlob> blob;
        CHECK(D3DCompile(shader,sizeof(shader)-1,nullptr,nullptr,nullptr,"main","ps_5_0",0,0,&blob,nullptr));
        CHECK(d->CreatePixelShader(blob->GetBufferPointer(),blob->GetBufferSize(),nullptr,&decode));
        CHECK(d->CreateShaderResourceView(target.Get(),nullptr,&srv));
        CHECK(d->CreateRenderTargetView(out.Get(),nullptr,&rtv));
        return 0;
    }
    int process(){
        if(!upload.blit(src.Get(),yuv.Get()))return 6;
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable=TRUE;stream.pInputSurface=iv.Get();stream.InputFrameOrField=frame;
        CHECK(vc->VideoProcessorBlt(vp.Get(),ov.Get(),frame,1,&stream));
        ++frame;
        if(!high)return io.blit(target.Get(),out.Get())?0:7;
        D3D11_VIEWPORT area{0,0,float(x),float(y),0,1};
        auto ctx=io.ctx.Get();
        ctx->RSSetViewports(1,&area);
        ctx->OMSetRenderTargets(1,rtv.GetAddressOf(),nullptr);
        ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx->VSSetShader(io.vs.Get(),nullptr,0);
        ctx->PSSetShader(decode.Get(),nullptr,0);
        ctx->PSSetShaderResources(0,1,srv.GetAddressOf());
        ctx->Draw(3,0);
        ctx->ClearState();
        return 0;
    }
    // Check the actual processor we will use. A positive capability bit and
    // S_OK both occur even when NVIDIA App has disabled the enhancement.
    // The chart is synthetic. Never map the viewer's screen for this check.
    int verify(){
        const bool scale=!high || w!=x || h!=y;
        std::vector<unsigned> pixels(w*h);
        for(UINT j=0;j<h;j++)for(UINT i=0;i<w;i++){
            unsigned v=j<h/2?(i<w/3?0:i<w*2/3?128:255):
                (((i+j/3)%17<8?43:204)+((i*33+j*7)%33));
            pixels[j*w+i]=0xff000000u+v*0x10101u;
        }
        io.ctx->UpdateSubresource(src.Get(),0,nullptr,pixels.data(),w*4,0);
        ComPtr<ID3D11Texture2D> stage;
        D3D11_TEXTURE2D_DESC t{};
        out->GetDesc(&t);
        t.BindFlags=0;t.Usage=D3D11_USAGE_STAGING;t.CPUAccessFlags=D3D11_CPU_ACCESS_READ;
        CHECK(io.dev->CreateTexture2D(&t,nullptr,&stage));
        std::vector<float> ref;
        for(int pass=scale?0:1;pass<=1;pass++){
            if(scale){
                UINT args[]={1,2,UINT(pass)};
                if(FAILED(vc->VideoProcessorSetStreamExtension(vp.Get(),0,&vsr,sizeof(args),args)))return 42;
            }
            for(int n=0;n<3;n++)if(int rc=process())return rc;
            io.ctx->CopyResource(stage.Get(),out.Get());
            D3D11_MAPPED_SUBRESOURCE m{};
            CHECK(io.ctx->Map(stage.Get(),0,D3D11_MAP_READ,0,&m));
            auto sample=[&](UINT i,UINT j)->float{
                const auto row=(const uint8_t*)m.pData+j*m.RowPitch;
                if(!high)return float(row[4*i+1]);
                return 80.f*DirectX::PackedVector::XMConvertHalfToFloat(((const uint16_t*)row)[4*i+1]);
            };
            const float black=sample(x/6,y/4), mid=sample(x/2,y/4), white=sample(5*x/6,y/4);
            double error=0;
            if(scale){
                size_t n=0;
                for(UINT j=y*5/8;j<y*7/8;j+=5)for(UINT i=3;i<x-3;i+=7){
                    if(!pass)ref.push_back(sample(i,j));
                    else error+=std::abs(ref[n++]-sample(i,j));
                }
            }
            io.ctx->Unmap(stage.Get(),0);
            // SDR passthrough has mid / white around .22 even if SDR white
            // equals the display peak. RTX HDR compresses this ratio.
            if(high && !(black<2 && white>=200 && white<=2200 && mid>=5 && mid<white*.185f))return 43;
            if(scale&&pass&&!(error>ref.size()*.35))return 42;
        }
        return 0;
    }
    int run(unsigned char* data){
        io.ctx->UpdateSubresource(src.Get(),0,nullptr,data,w*4,0);
        if(int rc=process())return rc;
        io.ctx->CopyResource(readback.Get(),out.Get());
        D3D11_MAPPED_SUBRESOURCE m{};
        CHECK(io.ctx->Map(readback.Get(),0,D3D11_MAP_READ,0,&m));
        auto dst=data+size_t(w)*h*4;
        const UINT stride=x*(high?8:4);
        for(UINT j=0;j<y;j++)memcpy(dst+j*stride,(const char*)m.pData+m.RowPitch*j,stride);
        io.ctx->Unmap(readback.Get(),0);
        return 0;
    }
};
#ifdef SYNCSTAGE_BUILTIN
extern "C" int syncstage_driver_worker(){
#else
int main(){
#endif
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_APPLICATION_DIR);
    HANDLE in=GetStdHandle(STD_INPUT_HANDLE),reply=GetStdHandle(STD_OUTPUT_HANDLE);
    struct Config{uint64_t mapping;UINT w,h,a,b;} c{};
    DWORD n=0;
    if(!ReadFile(in,&c,sizeof(c),&n,nullptr)||n!=sizeof(c))return 1;
#ifdef SYNCSTAGE_BUILTIN
    const bool high=(c.a&0x80000000u)!=0;
    const UINT ow=c.a&0x7fffffffu,oh=c.b;
    if(ow>2560||oh>2560||ow*oh>3686400||c.w>ow||c.h>oh||c.w*c.h>2073600)return 2;
#else
    bool high=c.b<128;
    UINT ow=high?c.w:c.a,oh=high?c.h:c.b;
#endif
    if(high&&!c.mapping)return 2;
    Probe p;
#ifdef SYNCSTAGE_BUILTIN
    unsigned char status=(unsigned char)p.init(c.w,c.h,ow,oh,high,true,!c.mapping);
    if(!status)status=(unsigned char)p.verify();
#else
    unsigned char status=(unsigned char)p.init(c.w,c.h,ow,oh,high,GetEnvironmentVariableW(L"SRE_DISABLE_EXTENSION",nullptr,0)==0,!c.mapping);
#endif
    HANDLE h=(HANDLE)c.mapping;
    auto data=!status&&h?(unsigned char*)MapViewOfFile(h,FILE_MAP_WRITE,0,0,c.w*c.h*4ull+ow*oh*(high?8ull:4ull)):nullptr;
    if(h)CloseHandle(h);
    if(!status&&h&&!data)return 5;
    while(WriteFile(reply,&status,1,&n,nullptr)&&n==1&&!status){
        unsigned char level;
        if(!ReadFile(in,&level,1,&n,nullptr)||n!=1||level<1||level>4)break;
        status=(unsigned char)(data?p.run(data):p.io.run(in,p.src.Get(),p.out.Get(),[&]{return p.process();}));
    }
    if(data)UnmapViewOfFile(data);
    return status;
}

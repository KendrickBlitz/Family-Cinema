#pragma once
// Shared NT handles are duplicated by the WebView host for this frame only.
// No mapped pixels or D3D context crosses the process boundary.
#include <d3d11_1.h>
#include <d3dcompiler.h>
#include <wrl/client.h>
#pragma comment(lib,"d3dcompiler.lib")
namespace sr {
using Microsoft::WRL::ComPtr;
struct Surface {
    ComPtr<ID3D11Texture2D> tex;
    ComPtr<IDXGIKeyedMutex> mutex;
    bool locked=false;
    ~Surface(){if(locked)mutex->ReleaseSync(0);}
    HRESULT open(ID3D11Device1* dev,HANDLE handle){
        HRESULT hr=dev->OpenSharedResource1(handle,IID_PPV_ARGS(&tex));
        if(FAILED(hr))return hr;
        if(FAILED(tex.As(&mutex)))return E_NOINTERFACE;
        {
            hr=mutex->AcquireSync(0,60);
            if(hr!=S_OK)return E_FAIL;
            locked=true;
        }
        return S_OK;
    }
};
struct IO {
    ComPtr<ID3D11Device1> dev;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<ID3DDeviceContextState> clean;
    ComPtr<ID3D11DeviceContext1> ctx1;
    ComPtr<ID3D11VertexShader> vs;
    ComPtr<ID3D11PixelShader> ps;
    ComPtr<ID3D11VideoDevice> video;
    ComPtr<ID3D11VideoContext1> vc;
    ComPtr<ID3D11VideoProcessorEnumerator> formats;
    ComPtr<ID3D11VideoProcessor> convert;
    ComPtr<ID3D11Texture2D> bgra;
    bool toNV12(ID3D11Texture2D* src,ID3D11Texture2D* dst,D3D11_TEXTURE2D_DESC d){
        if(!convert){
            D3D11_VIDEO_PROCESSOR_CONTENT_DESC c{};
            c.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
            c.InputWidth=c.OutputWidth=d.Width;c.InputHeight=c.OutputHeight=d.Height;
            c.InputFrameRate=c.OutputFrameRate={60,1};
            if(FAILED(dev.As(&video))||FAILED(ctx.As(&vc))||
               FAILED(video->CreateVideoProcessorEnumerator(&c,&formats))||
               FAILED(video->CreateVideoProcessor(formats.Get(),0,&convert)))return false;
            vc->VideoProcessorSetStreamAutoProcessingMode(convert.Get(),0,FALSE);
            vc->VideoProcessorSetStreamColorSpace1(convert.Get(),0,DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709);
            // WebView2 tags the NV12 return stream as limited SMPTE 170M.
            // Match that matrix at this boundary only. Gaming SR uses BT.709 internally.
            vc->VideoProcessorSetOutputColorSpace1(convert.Get(),DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P601);
            if(d.Format!=DXGI_FORMAT_B8G8R8A8_UNORM){
                d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
                d.BindFlags=D3D11_BIND_RENDER_TARGET|D3D11_BIND_SHADER_RESOURCE;
                d.MiscFlags=0;
                if(FAILED(dev->CreateTexture2D(&d,nullptr,&bgra)))return false;
            }
        }
        if(bgra && !blit(src,bgra.Get()))return false;
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC i{}; i.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC o{};o.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
        ComPtr<ID3D11VideoProcessorInputView> iv;
        ComPtr<ID3D11VideoProcessorOutputView> ov;
        if(FAILED(video->CreateVideoProcessorInputView(bgra?bgra.Get():src,formats.Get(),&i,&iv))||
           FAILED(video->CreateVideoProcessorOutputView(dst,formats.Get(),&o,&ov)))return false;
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable=TRUE;stream.pInputSurface=iv.Get();
        return SUCCEEDED(vc->VideoProcessorBlt(convert.Get(),ov.Get(),0,1,&stream));
    }
    bool init(ID3D11Device* base){
        if(FAILED(base->QueryInterface(IID_PPV_ARGS(&dev))))return false;
        dev->GetImmediateContext(&ctx);
        const D3D_FEATURE_LEVEL level=dev->GetFeatureLevel();
        if(FAILED(ctx.As(&ctx1))||FAILED(dev->CreateDeviceContextState(0,&level,1,D3D11_SDK_VERSION,
               __uuidof(ID3D11Device),nullptr,&clean)))return false;
        const char code[]=R"(
        float4 vert(uint i:SV_VertexID):SV_Position{
            return float4(i==2?3:-1,i==1?3:-1,0,1);
        }
        Texture2D<float4> src:register(t0);
        float4 frag(float4 p:SV_Position):SV_Target{return float4(src.Load(int3(p.xy,0)).rgb,1);}
        )";
        ComPtr<ID3DBlob> v,p;
        return SUCCEEDED(D3DCompile(code,sizeof(code)-1,nullptr,nullptr,nullptr,"vert","vs_4_0",0,0,&v,nullptr))&&
               SUCCEEDED(D3DCompile(code,sizeof(code)-1,nullptr,nullptr,nullptr,"frag","ps_4_0",0,0,&p,nullptr))&&
               SUCCEEDED(dev->CreateVertexShader(v->GetBufferPointer(),v->GetBufferSize(),nullptr,&vs))&&
               SUCCEEDED(dev->CreatePixelShader(p->GetBufferPointer(),p->GetBufferSize(),nullptr,&ps));
    }
    bool blit(ID3D11Texture2D* src,ID3D11Texture2D* dst){
        D3D11_TEXTURE2D_DESC a{},b{};
        src->GetDesc(&a);dst->GetDesc(&b);
        if(a.Width!=b.Width||a.Height!=b.Height||a.ArraySize!=1||b.ArraySize!=1||a.MipLevels!=1||b.MipLevels!=1)return false;
        auto sdr=[](DXGI_FORMAT f){return f==DXGI_FORMAT_B8G8R8A8_UNORM||f==DXGI_FORMAT_R8G8B8A8_UNORM;};
        if(sdr(a.Format)&&b.Format==DXGI_FORMAT_NV12)return toNV12(src,dst,a);
        if(!sdr(a.Format)||!sdr(b.Format))return false;
        if(a.Format==b.Format){ctx->CopyResource(dst,src);return true;}
        ComPtr<ID3D11ShaderResourceView> srv;
        ComPtr<ID3D11RenderTargetView> rtv;
        if(FAILED(dev->CreateShaderResourceView(src,nullptr,&srv))||FAILED(dev->CreateRenderTargetView(dst,nullptr,&rtv)))return false;
        ComPtr<ID3DDeviceContextState> saved;
        ctx1->SwapDeviceContextState(clean.Get(),&saved);
        D3D11_VIEWPORT vp{0,0,float(a.Width),float(a.Height),0,1};
        ctx->RSSetViewports(1,&vp);
        ctx->OMSetRenderTargets(1,rtv.GetAddressOf(),nullptr);
        ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx->VSSetShader(vs.Get(),nullptr,0);
        ctx->PSSetShader(ps.Get(),nullptr,0);
        ctx->PSSetShaderResources(0,1,srv.GetAddressOf());
        ctx->Draw(3,0);
        ctx->ClearState();
        ctx1->SwapDeviceContextState(saved.Get(),nullptr);
        return true;
    }
    template<typename F>
    int run(HANDLE pipe,ID3D11Texture2D* input,ID3D11Texture2D* output,F infer){
        HANDLE h[2]{};DWORD n=0;
        if(!ReadFile(pipe,h,sizeof(h),&n,nullptr)||n!=sizeof(h))return 51;
        Surface a,b;
        auto src=a.open(dev.Get(),h[0]),dst=b.open(dev.Get(),h[1]);
        CloseHandle(h[0]);CloseHandle(h[1]);
        if(FAILED(src)||FAILED(dst)){fprintf(stderr,"Open texture %lx %lx\n",src,dst);return 52;}
        if(!blit(a.tex.Get(),input))return 53;
        if(int err=infer())return err;
        if(!blit(output,b.tex.Get()))return 54;
        ctx->Flush();
        return 0;
    }
};
}

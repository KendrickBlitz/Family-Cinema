// Native scRGB output, Windows Graphics Capture and the production SDR shader.
// Only captures this process's test pattern or the dedicated child from the lab.
#define NOMINMAX
#include <windows.h>
#include <d3d11_4.h>
#include <dxgi1_6.h>
#include <d3dcompiler.h>
#include <DirectXPackedVector.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <cstdio>
#include <filesystem>
#include <vector>
#ifdef HDR_GRAY
#include <algorithm>
#include <dwmapi.h>
#pragma comment(lib,"dwmapi.lib")
#endif
#include <wrl/client.h>
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace DirectX::PackedVector;
using Microsoft::WRL::ComPtr;
using winrt::check_hresult;
using Texture=ComPtr<ID3D11Texture2D>;
using namespace std::filesystem;

struct Lab {
    ComPtr<ID3D11Device> device;
    ComPtr<ID3D11DeviceContext> ctx;
    ComPtr<IDXGISwapChain3> chain;
    Texture pattern;
    int width=640,height=360;
    Lab(){
        check_hresult(D3D11CreateDevice(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr,0,D3D11_SDK_VERSION,&device,nullptr,&ctx));
    }
    HWND create(){
        HWND hwnd=CreateWindowExW(0,L"STATIC",L"SyncStage HDR calibration",WS_VISIBLE|WS_POPUP,
            80,80,width,height,nullptr,nullptr,GetModuleHandle(nullptr),nullptr);
        if(!hwnd)winrt::throw_last_error();
        ComPtr<IDXGIFactory2> factory;
        check_hresult(CreateDXGIFactory1(IID_PPV_ARGS(&factory)));
        DXGI_SWAP_CHAIN_DESC1 d{};
        d.Width=width;d.Height=height;d.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;
        d.SampleDesc.Count=1;d.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;d.BufferCount=2;
        d.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
        ComPtr<IDXGISwapChain1> sc;
        check_hresult(factory->CreateSwapChainForHwnd(device.Get(),hwnd,&d,nullptr,nullptr,&sc));
        check_hresult(sc.As(&chain));
        check_hresult(chain->SetColorSpace1(DXGI_COLOR_SPACE_RGB_FULL_G10_NONE_P709));
        ComPtr<IDXGIOutput> out;ComPtr<IDXGIOutput6> monitor;
        check_hresult(sc->GetContainingOutput(&out));
        check_hresult(out.As(&monitor));
        DXGI_OUTPUT_DESC1 info{};
        check_hresult(monitor->GetDesc1(&info));
        printf("DXGI color space=%d bits=%u peak=%.1f fullFrame=%.1f\n",info.ColorSpace,info.BitsPerColor,info.MaxLuminance,info.MaxFullFrameLuminance);
        std::vector<XMHALF4> pixels;
        const float values[]={0,.18f,.75f,1,2,4,8,12};
        for(int j=0;j<height;j++)for(int i=0;i<width;i++){
            float l=abs(j-height/2)<36?values[i/80]:.03f;
            pixels.emplace_back(l,l,l,1.f);
        }
        D3D11_TEXTURE2D_DESC desc{};desc.Width=width;desc.Height=height;
        desc.SampleDesc.Count=desc.MipLevels=desc.ArraySize=1;
        desc.Format=d.Format;desc.BindFlags=D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA init{pixels.data(),UINT(width*8),0};
        check_hresult(device->CreateTexture2D(&desc,&init,&pattern));
        present();
        return hwnd;
    }
    void present(){
        MSG msg;
        while(PeekMessageW(&msg,nullptr,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessageW(&msg);}
        if(!chain)return;
        Texture buffer;
        check_hresult(chain->GetBuffer(0,IID_PPV_ARGS(&buffer)));
        ctx->CopyResource(buffer.Get(),pattern.Get());
        check_hresult(chain->Present(1,0));
    }
    Texture capture(HWND hwnd){
        ComPtr<IDXGIDevice> dx;
        check_hresult(device.As(&dx));
        winrt::Windows::Foundation::IInspectable obj{nullptr};
        check_hresult(CreateDirect3D11DeviceFromDXGIDevice(dx.Get(),reinterpret_cast<::IInspectable**>(winrt::put_abi(obj))));
        auto interop=winrt::get_activation_factory<GraphicsCaptureItem,IGraphicsCaptureItemInterop>();
        GraphicsCaptureItem item{nullptr};
        check_hresult(interop->CreateForWindow(hwnd,winrt::guid_of<GraphicsCaptureItem>(),winrt::put_abi(item)));
        auto pool=Direct3D11CaptureFramePool::CreateFreeThreaded(obj.as<Direct3D11::IDirect3DDevice>(),
            DirectXPixelFormat::R16G16B16A16Float,2,item.Size());
        auto session=pool.CreateCaptureSession(item);
        session.IsCursorCaptureEnabled(false);
        session.StartCapture();
        Texture result;
        for(int i=0;i<100;i++){
            present();Sleep(12);
            auto frame=pool.TryGetNextFrame();
            if(!frame)continue;
            auto access=frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
            Texture src;check_hresult(access->GetInterface(IID_PPV_ARGS(&src)));
            D3D11_TEXTURE2D_DESC d{};src->GetDesc(&d);
            if(!result){
                width=d.Width;height=d.Height;
                d.MiscFlags=0;d.BindFlags=D3D11_BIND_SHADER_RESOURCE;
                check_hresult(device->CreateTexture2D(&d,nullptr,&result));
            }
            ctx->CopyResource(result.Get(),src.Get());
            frame.Close();
            if(i>10)break;
        }
        session.Close();pool.Close();
        if(!result)winrt::throw_hresult(E_FAIL);
        return result;
    }
    Texture replay(float white){
        const float values[]={0,.18f,.75f,1,2,4,8,12};
        std::vector<XMHALF4> pattern;
        for(int j=0;j<height;j++)for(int i=0;i<width;i++){
            float l=values[i/80]*white/80;
            pattern.emplace_back(l,l,l,1.f);
        }
        D3D11_TEXTURE2D_DESC d{};d.Width=width;d.Height=height;
        d.SampleDesc.Count=d.MipLevels=d.ArraySize=1;
        d.Format=DXGI_FORMAT_R16G16B16A16_FLOAT;d.BindFlags=D3D11_BIND_SHADER_RESOURCE;
        D3D11_SUBRESOURCE_DATA init{pattern.data(),UINT(width*8),0};
        Texture t;check_hresult(device->CreateTexture2D(&d,&init,&t));return t;
    }
    Texture toneMap(Texture input,float white=0){
        D3D11_TEXTURE2D_DESC d{};input->GetDesc(&d);d.Format=DXGI_FORMAT_B8G8R8A8_UNORM;
        d.BindFlags=D3D11_BIND_RENDER_TARGET;
        Texture mapped;check_hresult(device->CreateTexture2D(&d,nullptr,&mapped));
        ComPtr<ID3D11ShaderResourceView> srv;ComPtr<ID3D11RenderTargetView> rtv;
        check_hresult(device->CreateShaderResourceView(input.Get(),nullptr,&srv));
        check_hresult(device->CreateRenderTargetView(mapped.Get(),nullptr,&rtv));
        ComPtr<ID3DBlob> v,p;
        const wchar_t* file=L"desktop/resources/desktop-hdr.hlsl";
        check_hresult(D3DCompileFromFile(file,nullptr,nullptr,"vertex","vs_4_0",0,0,&v,nullptr));
        ComPtr<ID3D11Buffer> cb;
        if(white>0){
            // Exercise the production shader with the actual desktop reference white.
            float values[4]={white};
            D3D11_BUFFER_DESC bd{};bd.ByteWidth=16;bd.BindFlags=D3D11_BIND_CONSTANT_BUFFER;
            D3D11_SUBRESOURCE_DATA init{values,0,0};
            check_hresult(device->CreateBuffer(&bd,&init,&cb));
            ctx->PSSetConstantBuffers(0,1,cb.GetAddressOf());
        }
        check_hresult(D3DCompileFromFile(file,nullptr,nullptr,"pixel","ps_4_0",0,0,&p,nullptr));
        ComPtr<ID3D11VertexShader> vs;ComPtr<ID3D11PixelShader> ps;
        check_hresult(device->CreateVertexShader(v->GetBufferPointer(),v->GetBufferSize(),nullptr,&vs));
        check_hresult(device->CreatePixelShader(p->GetBufferPointer(),p->GetBufferSize(),nullptr,&ps));
        D3D11_VIEWPORT viewport{0,0,float(width),float(height),0,1};
        ctx->RSSetViewports(1,&viewport);
        ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        ctx->VSSetShader(vs.Get(),nullptr,0);ctx->PSSetShader(ps.Get(),nullptr,0);
        ctx->PSSetShaderResources(0,1,srv.GetAddressOf());
        ctx->OMSetRenderTargets(1,rtv.GetAddressOf(),nullptr);
        ctx->Draw(3,0);ctx->ClearState();
        return mapped;
    }
#ifdef HDR_GRAY
    RECT client{};
    double movieAspect=0;
    void locate(HWND hwnd){
        RECT frame{};
        check_hresult(DwmGetWindowAttribute(hwnd,DWMWA_EXTENDED_FRAME_BOUNDS,&frame,sizeof frame));
        if(!GetClientRect(hwnd,&client))winrt::throw_last_error();
        POINT origin{};
        if(!ClientToScreen(hwnd,&origin))winrt::throw_last_error();
        const auto w=client.right,h=client.bottom;
        // Reject resized or cropped fixtures rather than sampling curtains as black.
        if(w<700||h<420||abs(double(w)/h-720./435.)>.015||
           abs(width-(frame.right-frame.left))>2||abs(height-(frame.bottom-frame.top))>2)
            winrt::throw_hresult(E_BOUNDS);
        OffsetRect(&client,origin.x-frame.left,origin.y-frame.top);
    }
#endif
    void sample(Texture t){
        D3D11_TEXTURE2D_DESC d{};t->GetDesc(&d);
        d.Usage=D3D11_USAGE_STAGING;d.CPUAccessFlags=D3D11_CPU_ACCESS_READ;d.BindFlags=0;
        Texture stage;check_hresult(device->CreateTexture2D(&d,nullptr,&stage));
        ctx->CopyResource(stage.Get(),t.Get());
        D3D11_MAPPED_SUBRESOURCE m{};
        check_hresult(ctx->Map(stage.Get(),0,D3D11_MAP_READ,0,&m));
#ifdef HDR_GRAY
        if(d.Format!=DXGI_FORMAT_R16G16B16A16_FLOAT)winrt::throw_hresult(E_FAIL);
        if(movieAspect>0){
            // Cinema view, centred, standard 86% framing. Measure the interior
            // of each patch in linear scRGB, excluding bars and edge pixels.
            const double w=client.right-client.left,h=client.bottom-client.top;
            const double fw=.86*std::min(w,h*movieAspect),fh=fw/movieAspect;
            constexpr int nx=48,ny=27;
            printf("[");
            for(int y=0;y<ny;y++)for(int x=0;x<nx;x++){
                double rgb[3]{};
                for(int j=0;j<12;j++)for(int i=0;i<12;i++){
                    int u=client.left+int((w-fw)*.5+fw*(x+(i+.5)/12)/nx);
                    int v=client.top+int((h-fh)*.5+fh*(y+(j+.5)/12)/ny);
                    if(u<0||v<0||u>=width||v>=height)winrt::throw_hresult(E_BOUNDS);
                    auto p=reinterpret_cast<XMHALF4*>(static_cast<BYTE*>(m.pData)+v*m.RowPitch)[u];
                    rgb[0]+=XMConvertHalfToFloat(p.x);
                    rgb[1]+=XMConvertHalfToFloat(p.y);
                    rgb[2]+=XMConvertHalfToFloat(p.z);
                }
                printf("%s[%.6f,%.6f,%.6f]",x||y?",":"",rgb[0]*80/144,rgb[1]*80/144,rgb[2]*80/144);
            }
            puts("]");
            ctx->Unmap(stage.Get(),0);
            return;
        }
        // Project the fixed seat-view fixture into the client area, excluding window chrome.
        // Return only median luminance, never persist a window image.
        auto spot=[&](int x,int y,bool mean=false){
            float values[49];int n=0;
            for(int j=-3;j<=3;j++)for(int i=-3;i<=3;i++){
                int u=client.left+MulDiv(x+i,client.right-client.left,720);
                int v=client.top+MulDiv(y+j,client.bottom-client.top,435);
                if(u<0||v<0||u>=width||v>=height)winrt::throw_hresult(E_BOUNDS);
                auto p=reinterpret_cast<XMHALF4*>(static_cast<BYTE*>(m.pData)+v*m.RowPitch)[u];
                values[n++]=80.f*(.2126f*XMConvertHalfToFloat(p.x)+.7152f*XMConvertHalfToFloat(p.y)+.0722f*XMConvertHalfToFloat(p.z));
            }
            if(mean){
                float sum=0;
                for(float value:values)sum+=value;
                return sum/49;
            }
            std::nth_element(values,values+24,values+49);
            return values[24];
        };
        printf("{\"spatialMean\":[%.6f,%.6f,%.6f,%.6f,%.6f,%.6f],\"film\":[",
               spot(30,112,true),spot(88,184,true),spot(388,31,true),spot(643,419,true),spot(525,391,true),spot(685,204,true));
        for(int x:{137,164,189,218,252,282,313,344,376,409,441,477,509,548,583,618})
            printf("%s%.5f",x==137?"":",",spot(x,210));
        printf("],\"room\":[%.5f,%.5f,%.5f,%.5f,%.5f,%.5f]}\n",
               spot(30,112),spot(88,184),spot(388,31),spot(643,419),spot(525,391),spot(685,204));
        ctx->Unmap(stage.Get(),0);
#else
        auto row=static_cast<BYTE*>(m.pData)+(height/2)*m.RowPitch;
        bool fp=d.Format==DXGI_FORMAT_R16G16B16A16_FLOAT;
        printf("%s:",fp?"scRGB":"SDR");
#ifdef HDR_HALL
        constexpr int columns=40;
#else
        constexpr int columns=8;
#endif
        for(int i=0;i<columns;i++){
            auto x=width*(2*i+1)/(2*columns);
            if(fp)printf(" %.3f",XMConvertHalfToFloat(reinterpret_cast<XMHALF4*>(row)[x].x));
            else printf(" %d",int(row[x*4+2]));
        }
        puts("");ctx->Unmap(stage.Get(),0);
#endif
    }
};
int main(int argc,char** argv){
    try{
#ifdef HDR_GRAY
        if((argc!=2&&argc!=3)||!argv[1][0]||argv[1][strspn(argv[1],"0123456789")])return 9;
        if(!SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2))return 9;
#endif
        winrt::init_apartment();
        Lab lab;
        if(argc==2 && !strcmp(argv[1],"--replay")){
            for(float white:{80.f,200.f,480.f}){
                auto input=lab.replay(white);
                printf("reference white %.0f\n",white);
                lab.sample(input);
                lab.sample(lab.toneMap(input));
                lab.sample(lab.toneMap(input,white));
            }
            return 0;
        }
        HWND hwnd=nullptr;
#ifdef HDR_GRAY
        if(argc==3){
            lab.movieAspect=std::stod(argv[2]);
            if(!(lab.movieAspect>=.2&&lab.movieAspect<=5))return 9;
        }
#endif
        if(argc>=2){
            DWORD pid=std::stoul(argv[1]);
            auto proc=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION,FALSE,pid);
            wchar_t name[1024]{};DWORD n=1024;
            if(!proc||!QueryFullProcessImageNameW(proc,0,name,&n)||
#ifdef HDR_GRAY
               canonical(name)!=canonical("data/hdr-gray-test/hall-test/SyncStage3D.exe"))return 4;
#elif defined(HDR_HALL)
               !equivalent(name,L"data/hdr37/hall-test/SyncStage3D.exe"))return 4;
#else
               !equivalent(name,L"data/sr36/app/SyncStage3D.exe"))return 4;
#endif
            CloseHandle(proc);
            for(auto w=GetTopWindow(nullptr);w;w=GetWindow(w,GW_HWNDNEXT)){
                DWORD owner=0;GetWindowThreadProcessId(w,&owner);
                if(owner==pid&&IsWindowVisible(w)&&!GetWindow(w,GW_OWNER)){hwnd=w;break;}
            }
            if(!hwnd)return 5;
        }else hwnd=lab.create();
        auto captured=lab.capture(hwnd);
#ifdef HDR_GRAY
        lab.locate(hwnd);
        lab.sample(captured);
#else
        lab.sample(captured);lab.sample(lab.toneMap(captured));
#endif
        if(argc==1)DestroyWindow(hwnd);
        return 0;
    }catch(winrt::hresult_error const& e){fprintf(stderr,"HDR %08x %ls\n",unsigned(e.code().value),e.message().c_str());return 1;}
}

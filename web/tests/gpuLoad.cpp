// Local 1080p WGC fixture. Compile from a VS Developer prompt:
// cl /O2 /EHsc /D_CRT_SECURE_NO_WARNINGS gpuLoad.cpp /link /SUBSYSTEM:WINDOWS
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <d3d11.h>
#include <dxgi1_5.h>
#include <d3dcompiler.h>
#include <mmsystem.h>
#include <chrono>
#include <vector>
#include <cstdio>
#include <thread>
#include <algorithm>
#pragma comment(lib,"d3d11")
#pragma comment(lib,"d3dcompiler")
#pragma comment(lib,"winmm")
#pragma comment(lib,"user32")
using Clock=std::chrono::steady_clock;
LRESULT CALLBACK proc(HWND w,UINT m,WPARAM a,LPARAM b){if(m==WM_DESTROY){PostQuitMessage(0);return 0;}return DefWindowProc(w,m,a,b);}
int WINAPI WinMain(HINSTANCE inst,HINSTANCE,LPSTR,int){
 WNDCLASSA wc={};wc.lpfnWndProc=proc;wc.hInstance=inst;wc.lpszClassName="CinemaBenchD3D";RegisterClassA(&wc);
 HWND w=CreateWindowExA(0,wc.lpszClassName,"CinemaBench D3D11 controlled source",WS_POPUP|WS_VISIBLE,10,10,1920,1080,nullptr,nullptr,inst,nullptr);
 DXGI_SWAP_CHAIN_DESC sd={};sd.BufferDesc.Width=1920;sd.BufferDesc.Height=1080;sd.BufferDesc.Format=DXGI_FORMAT_R8G8B8A8_UNORM;sd.SampleDesc.Count=1;sd.BufferUsage=DXGI_USAGE_RENDER_TARGET_OUTPUT;sd.BufferCount=2;sd.OutputWindow=w;sd.Windowed=TRUE;sd.SwapEffect=DXGI_SWAP_EFFECT_FLIP_DISCARD;
 bool stress=GetEnvironmentVariableA("SYNCSTAGE_BENCH_UNCAPPED",nullptr,0)>0;
 if(stress)sd.Flags=DXGI_SWAP_CHAIN_FLAG_ALLOW_TEARING;
 ID3D11Device* dev;ID3D11DeviceContext* ctx;IDXGISwapChain* swap;
 if(FAILED(D3D11CreateDeviceAndSwapChain(nullptr,D3D_DRIVER_TYPE_HARDWARE,nullptr,0,nullptr,0,D3D11_SDK_VERSION,&sd,&swap,&dev,nullptr,&ctx)))return 2;
 ID3D11Texture2D* buf;swap->GetBuffer(0,__uuidof(ID3D11Texture2D),(void**)&buf);ID3D11RenderTargetView* rt;dev->CreateRenderTargetView(buf,nullptr,&rt);
 const bool light=GetEnvironmentVariableA("SYNCSTAGE_BENCH_LIGHT",nullptr,0)>0;
 const char* shader=R"(cbuffer P:register(b0){float t;float marker;float2 pad;};
 float4 vs(uint i:SV_VertexID):SV_Position {return float4(i==2?3:-1,i==1?3:-1,0,1);}
 float4 ps(float4 p:SV_Position):SV_Target {if(marker>0&&p.y<64){
  uint n=(uint)marker;uint gray=n^(n>>1);
  float b=((gray>>uint(p.x/120))&1)?0.68:0.16;
  return float4(b,b,b,1);
 }float2 uv=p.xy/1080;float v=0;[loop]for(int i=1;i<=ITERATIONS;i++){v+=sin(uv.x*i*11+t)*cos(uv.y*i*8-t*0.6)/i;}return float4(.45+.3*sin(v+uv.x),.45+.4*cos(v+uv.y),.4+.3*sin(v*2+t),1);})";
 D3D_SHADER_MACRO macros[]={{"ITERATIONS",light?"12":"2000"},{nullptr,nullptr}};
 ID3DBlob *vb,*pb; if(FAILED(D3DCompile(shader,strlen(shader),nullptr,macros,nullptr,"vs","vs_5_0",D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&vb,nullptr))||FAILED(D3DCompile(shader,strlen(shader),nullptr,macros,nullptr,"ps","ps_5_0",D3DCOMPILE_OPTIMIZATION_LEVEL3,0,&pb,nullptr)))return 3;
 ID3D11VertexShader* vs;dev->CreateVertexShader(vb->GetBufferPointer(),vb->GetBufferSize(),nullptr,&vs);
 ID3D11PixelShader* ps;dev->CreatePixelShader(pb->GetBufferPointer(),pb->GetBufferSize(),nullptr,&ps);
 D3D11_BUFFER_DESC bd={};bd.ByteWidth=16;bd.Usage=D3D11_USAGE_DEFAULT;bd.BindFlags=D3D11_BIND_CONSTANT_BUFFER;ID3D11Buffer* cb;dev->CreateBuffer(&bd,nullptr,&cb);
 D3D11_VIEWPORT vp={0,0,1920,1080,0,1};ctx->RSSetViewports(1,&vp);ctx->IASetPrimitiveTopology(D3D11_PRIMITIVE_TOPOLOGY_TRIANGLELIST);ctx->VSSetShader(vs,nullptr,0);ctx->PSSetShader(ps,nullptr,0);ctx->PSSetConstantBuffers(0,1,&cb);
 FILE* f=fopen("presents.csv","w");if(!f)return 4;fprintf(f,"unixMS,intervalMS\n");timeBeginPeriod(1);
 // Optional reference sequence. Only display generated lab frames.
 char path[1024]={}; std::vector<ID3D11Texture2D*> clip;
 if(GetEnvironmentVariableA("SYNCSTAGE_BENCH_CLIP",path,sizeof(path))){
   FILE* raw=fopen(path,"rb"); if(!raw)return 5;
   std::vector<unsigned char> rgba(1920*1080*4);
   D3D11_TEXTURE2D_DESC d={};buf->GetDesc(&d);d.BindFlags=D3D11_BIND_SHADER_RESOURCE;d.MiscFlags=0;
   while(clip.size()<60 && fread(rgba.data(),1,rgba.size(),raw)==rgba.size()){
     D3D11_SUBRESOURCE_DATA pixels={rgba.data(),1920*4,0};ID3D11Texture2D* img=nullptr;
     if(FAILED(dev->CreateTexture2D(&d,&pixels,&img)))return 6;clip.push_back(img);
   }
   fclose(raw);if(clip.empty())return 7;
 }
 HANDLE tick=light?CreateWaitableTimerExW(nullptr,nullptr,CREATE_WAITABLE_TIMER_HIGH_RESOLUTION,TIMER_ALL_ACCESS):nullptr;
 char freeze[MAX_PATH]={};
 GetEnvironmentVariableA("SYNCSTAGE_BENCH_STILL",freeze,sizeof(freeze));
 auto start=Clock::now(),prev=start;unsigned frames=0;
 while(std::chrono::duration<double>(Clock::now()-start).count()<75){
  MSG m;while(PeekMessage(&m,nullptr,0,0,PM_REMOVE)){if(m.message==WM_QUIT){fclose(f);return 0;}TranslateMessage(&m);DispatchMessage(&m);}
  if(freeze[0]&&GetFileAttributesA(freeze)!=INVALID_FILE_ATTRIBUTES){Sleep(10);continue;}
  if(!clip.empty()){
    auto i=size_t(std::chrono::duration<double>(Clock::now()-start).count()*60)%clip.size();
    ctx->CopyResource(buf,clip[i]);
  }else{
  float values[]={float(std::chrono::duration<double>(Clock::now()-start).count()),light?float(frames+1):0.f,0,0};ctx->UpdateSubresource(cb,0,nullptr,values,0,0);ctx->OMSetRenderTargets(1,&rt,nullptr);ctx->Draw(3,0);
  }
  if(light){
    auto deadline=start+std::chrono::microseconds((frames+1)*1000000LL/120);
    LARGE_INTEGER due{};
    due.QuadPart=-std::chrono::duration_cast<std::chrono::nanoseconds>(deadline-Clock::now()).count()/100;
    if(due.QuadPart<0 && tick && SetWaitableTimer(tick,&due,0,nullptr,nullptr,FALSE))
      WaitForSingleObject(tick,50);
    else std::this_thread::sleep_until(deadline);
  }
  if(FAILED(swap->Present(0,stress?DXGI_PRESENT_ALLOW_TEARING:0)))break;
  auto now=Clock::now();double dt=std::chrono::duration<double,std::milli>(now-prev).count();prev=now;
  auto unixMs=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();fprintf(f,"%lld,%.5f\n",(long long)unixMs,dt);if((++frames%120)==0)fflush(f);
  // Uncapped. Bound submission through the DXGI swap chain.
 }
 if(tick)CloseHandle(tick);
 buf->Release();for(auto img:clip)img->Release();
 timeEndPeriod(1);fclose(f);return 0;
}

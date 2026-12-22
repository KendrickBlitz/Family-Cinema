// Isolated Windows App SDK VideoScaler experiment. Same bounded frame exchange as RTX.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <cstdio>
#include <chrono>
#include <tmmintrin.h>
#include <winrt/Windows.Foundation.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Storage.Streams.h>
#include <winrt/Windows.Graphics.Imaging.h>
#include <winrt/Windows.Graphics.DirectX.Direct3D11.h>
#include <winrt/Microsoft.Graphics.Imaging.h>
#include <winrt/Microsoft.Windows.AI.Video.h>

#include "surfaces.h"
#include "../texture-io.h"
using namespace winrt::Microsoft::Windows::AI;
using namespace winrt::Microsoft::Windows::AI::Video;
using namespace winrt::Microsoft::Graphics::Imaging;
using winrt::Windows::Storage::Streams::Buffer;
struct Stream {
    std::unique_ptr<Surfaces> gpu;
    VideoScaler scaler{nullptr};
    VideoScalerOptions opts{nullptr};
    Buffer src{nullptr}, dst{nullptr};
    ImageBuffer input{nullptr}, output{nullptr};
    static ImageBuffer image(Buffer& buffer, unsigned w, unsigned h) {
        buffer=Buffer(w*h*3);
        buffer.Length(buffer.Capacity());
        return ImageBuffer::CreateForBuffer(buffer,ImageBufferPixelFormat::Bgr8,w,h,w*3);
    }
    // WebView2 exchanges full-range RGBA; Gaming SR accepts packed BGR8.
    // Keep the last group scalar so neither mapping is read past its end.
    static void convert(unsigned char* dst,const unsigned char* src,unsigned count,bool pack) {
        const auto shuffle=pack ? _mm_setr_epi8(2,1,0,6,5,4,10,9,8,14,13,12,-1,-1,-1,-1)
                                : _mm_setr_epi8(2,1,0,-1,5,4,3,-1,8,7,6,-1,11,10,9,-1);
        const auto alpha=_mm_set1_epi32(pack?0:0xff000000);
        while(count>=6){
            auto v=_mm_loadu_si128(reinterpret_cast<const __m128i*>(src));
            _mm_storeu_si128(reinterpret_cast<__m128i*>(dst),_mm_or_si128(_mm_shuffle_epi8(v,shuffle),alpha));
            src+=pack?16:12; dst+=pack?12:16; count-=4;
        }
        while(count--){
            dst[0]=src[2];dst[1]=src[1];dst[2]=src[0];if(!pack)dst[3]=255;
            src+=pack?4:3; dst+=pack?3:4;
        }
    }
    void open(unsigned w,unsigned h,unsigned x,unsigned y,bool direct=true,bool shared=false) {
        VideoScalerCreationOptions create;
        create.Scenario(VideoScalerScenario::Gaming);
        create.ExecutionDevice(AIComputeDevice::GPU);
        create.QualityPreference(VideoScalerQualityPreference::Automatic);
        scaler=VideoScaler::CreateAsync(create).get();
        opts=VideoScalerOptions();
        if(direct && !(w%2||h%2||x%2||y%2)){
            opts.InputColorRange(VideoColorRange::Limited);
            opts.InputColorMatrix(VideoColorMatrix::Bt709);
            gpu=std::make_unique<Surfaces>();
            gpu->init(w,h,x,y,shared);
            return;
        }
        input=image(src,w,h);
        output=image(dst,x,y);
    }
    int run(unsigned char* rgba) {
        if(gpu){
            gpu->upload(rgba);
            auto status=scaler.Scale(gpu->input,gpu->output,opts).Status();
            if(status!=VideoScalerStatus::Success)return 30+int(status);
            gpu->download(rgba);
            return 0;
        }
        convert(src.data(),rgba,src.Length()/3,true);
        auto status=scaler.ScaleImageBuffer(input,output,opts).Status();
        if(status!=VideoScalerStatus::Success)return 30+int(status);
        convert(rgba+src.Length()/3*4,dst.data(),dst.Length()/3,false);
        return 0;
    }
};
int main(int argc,char** argv) {
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32|LOAD_LIBRARY_SEARCH_APPLICATION_DIR);
    try {
        winrt::init_apartment();
        Stream stream;
        if(argc==2 && (!strcmp(argv[1],"--probe")||!strcmp(argv[1],"--buffer"))){
            stream.open(1280,720,1920,1080,!strcmp(argv[1],"--probe"));
            auto pixels=std::make_unique<unsigned char[]>((1280*720+1920*1080)*4);
            for(unsigned i=0;i<1280*720;++i){
                auto p=pixels.get()+i*4;
                p[0]=p[1]=p[2]=(i%1280<640?32:192);p[3]=255;
            }
            int result=stream.run(pixels.get());
            if(!result){
                auto start=std::chrono::steady_clock::now();
                for(int i=0;i<60;i++)if((result=stream.run(pixels.get())))return result;
                printf("Mean frame ms %.3f ",std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-start).count()/60);
            }
            auto q=pixels.get()+1280*720*4;
            printf("Gaming/GPU status=%d dark=%u bright=%u\n",result,q[400*4],q[1500*4]);
            if(result)return result;
            if(q[400*4]+80>=q[1500*4])return 39;
            for(unsigned i=0;i<1280*720;++i){
                auto p=pixels.get()+i*4;
                const bool red=i%1280<640;
                p[0]=red?210:20;p[1]=30;p[2]=red?20:210;p[3]=255;
            }
            if((result=stream.run(pixels.get())))return result;
            auto left=q+(500*1920+480)*4,right=q+(500*1920+1440)*4;
            printf("red=%u,%u,%u blue=%u,%u,%u\n",left[0],left[1],left[2],right[0],right[1],right[2]);
            return left[0]>left[2]+100 && right[2]>right[0]+100 && left[3]==255 && right[3]==255 ? 0:42;
        }
        HANDLE in=GetStdHandle(STD_INPUT_HANDLE),out=GetStdHandle(STD_OUTPUT_HANDLE);
        struct Config { uint64_t handle; unsigned w,h,x,y; } c{};
        DWORD n;
        if(!ReadFile(in,&c,sizeof(c),&n,nullptr)||n!=sizeof(c))return 1;
        const auto [handle,w,h,x,y]=c;
        if(w<128||h<128||w>x||h>y||x>2560||y>2560||w*h>2073600||x*y>3686400||x>2*w||y>2*h)return 2;
        auto mapping=reinterpret_cast<HANDLE>(handle);
        auto data=!handle?nullptr:static_cast<unsigned char*>(MapViewOfFile(mapping,FILE_MAP_WRITE,0,0,(w*h+x*y)*4));
        if(handle)CloseHandle(mapping);
        if(handle&&!data)return 3;
        sr::IO io;
        stream.open(w,h,x,y,true,!handle);
        if(!handle&&(!stream.gpu||!io.init(stream.gpu->dev.Get())))return 50;
        unsigned char status=0;
        while(WriteFile(out,&status,1,&n,nullptr)&&n==1&&!status){
            unsigned char tick;
            if(!ReadFile(in,&tick,1,&n,nullptr)||n!=1||tick<1||tick>4)break;
            status=static_cast<unsigned char>(handle?stream.run(data):
                io.run(in,stream.gpu->rgb.Get(),stream.gpu->scaled.Get(),[&]{
                    stream.gpu->convert();
                    auto result=stream.scaler.Scale(stream.gpu->input,stream.gpu->output,stream.opts).Status();
                    return result==VideoScalerStatus::Success?0:30+int(result);
                }));
        }
        if(data)UnmapViewOfFile(data);
        return status;
    }catch(winrt::hresult_error const& error){
        fprintf(stderr,"Gaming SR HRESULT %08x %ls\n",unsigned(error.code().value),error.message().c_str());
        return 40;
    }catch(...){return 41;}
}

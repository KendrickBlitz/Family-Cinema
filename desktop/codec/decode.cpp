// Isolated low-delay FFmpeg D3D11VA worker. The parent supplies only a
// duplicated mapping and complete access units. No demuxer, URLs or file I/O.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <cstdint>
#include <cstring>
#include <cstdio>
#include <d3d11_4.h>
#include "../texture-io.h"
extern "C" {
#include <libavcodec/avcodec.h>
#include <libavutil/hwcontext.h>
}

namespace {
constexpr uint32_t capacity=2*1024*1024;
struct Config { uint64_t mapping; uint32_t w,h,codec,reserved; };
static_assert(sizeof(Config)==24);

bool pipe(bool write, void* data, DWORD length){
    auto fd=GetStdHandle(write?STD_OUTPUT_HANDLE:STD_INPUT_HANDLE);
    auto p=static_cast<uint8_t*>(data);
    while(length){
        DWORD n=0;
        if(!(write?WriteFile(fd,p,length,&n,nullptr):ReadFile(fd,p,length,&n,nullptr))||!n)return false;
        p+=n;
        length-=n;
    }
    return true;
}

struct Decoder {
    Config c{};
    uint8_t* mem=nullptr;
    AVCodecContext* ctx=nullptr;
    AVPacket* pkt=av_packet_alloc();
    AVFrame* gpu=av_frame_alloc();
    AVFrame* cpu=av_frame_alloc();
    int64_t pts=0;
    ~Decoder(){
        av_packet_free(&pkt);
        av_frame_free(&gpu);
        av_frame_free(&cpu);
        avcodec_free_context(&ctx);
        if(mem)UnmapViewOfFile(mem);
    }
    static AVPixelFormat choose(AVCodecContext*,const AVPixelFormat* formats){
        for(;*formats!=AV_PIX_FMT_NONE;formats++)
            if(*formats==AV_PIX_FMT_D3D11)return *formats;
        return AV_PIX_FMT_NONE; // no silent CPU decode
    }
    bool init(){
        if(!pkt||!gpu||!cpu||!pipe(false,&c,sizeof(c))||c.codec<1||c.codec>2||
           c.w<128||c.h<128||c.w>2560||c.h>2560||c.w*c.h>3686400||((c.w|c.h)&1))return false;
        mem=static_cast<uint8_t*>(MapViewOfFile(reinterpret_cast<HANDLE>(c.mapping),
            FILE_MAP_READ|FILE_MAP_WRITE,0,0,capacity+16+3*c.w*c.h));
        CloseHandle(reinterpret_cast<HANDLE>(c.mapping));
        c.mapping=0;
        if(!mem)return false;
        const auto codec=avcodec_find_decoder(c.codec==1?AV_CODEC_ID_AV1:AV_CODEC_ID_HEVC);
        if(!codec)return false;
        ctx=avcodec_alloc_context3(codec);
        if(!ctx)return false;
        ctx->width=c.w;ctx->height=c.h;
        ctx->thread_count=1;
        ctx->max_pixels=uint64_t(c.w+128)*(c.h+128);
        ctx->flags|=AV_CODEC_FLAG_LOW_DELAY;
        ctx->get_format=choose;
        return av_hwdevice_ctx_create(&ctx->hw_device_ctx,AV_HWDEVICE_TYPE_D3D11VA,nullptr,nullptr,0)>=0
            &&avcodec_open2(ctx,codec,nullptr)>=0;
    }
    sr::ComPtr<ID3D11Device1> device;
    sr::ComPtr<ID3D11DeviceContext> context;
    sr::ComPtr<ID3D11VideoDevice> vd;
    sr::ComPtr<ID3D11VideoContext1> vc;
    sr::ComPtr<ID3D11VideoProcessorEnumerator> formats;
    sr::ComPtr<ID3D11VideoProcessor> processor;
    bool export_sdr(HANDLE handle){
        auto source=reinterpret_cast<ID3D11Texture2D*>(gpu->data[0]);
        D3D11_TEXTURE2D_DESC d{};
        source->GetDesc(&d);
        if(d.Format!=DXGI_FORMAT_NV12||gpu->color_range==AVCOL_RANGE_JPEG||
           (gpu->colorspace!=AVCOL_SPC_UNSPECIFIED&&gpu->colorspace!=AVCOL_SPC_BT709)||
           gpu->color_trc==AVCOL_TRC_SMPTE2084||gpu->color_trc==AVCOL_TRC_ARIB_STD_B67)return false;
        if(!device){
            sr::ComPtr<ID3D11Device> base;
            source->GetDevice(&base);
            if(FAILED(base.As(&device)))return false;
            device->GetImmediateContext(&context);
        }
        sr::Surface output;
        if(FAILED(output.open(device.Get(),handle)))return false;
        D3D11_TEXTURE2D_DESC out{};
        output.tex->GetDesc(&out);
        if(out.Format!=DXGI_FORMAT_NV12||out.Width!=c.w||out.Height!=c.h)return false;
        if(!processor){
            D3D11_VIDEO_PROCESSOR_CONTENT_DESC desc{};
            desc.InputFrameFormat=D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE;
            desc.InputWidth=d.Width;desc.InputHeight=d.Height;
            desc.OutputWidth=c.w;desc.OutputHeight=c.h;
            desc.InputFrameRate=desc.OutputFrameRate={60,1};
            if(FAILED(device.As(&vd))||FAILED(context.As(&vc))||
               FAILED(vd->CreateVideoProcessorEnumerator(&desc,&formats))||
               FAILED(vd->CreateVideoProcessor(formats.Get(),0,&processor)))return false;
            // The WebView2 output track tags NV12 as limited 601. Never pass
            // PQ/HLG or 10-bit surfaces through this 8-bit transport.
            vc->VideoProcessorSetStreamAutoProcessingMode(processor.Get(),0,FALSE);
            vc->VideoProcessorSetStreamColorSpace1(processor.Get(),0,DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
            vc->VideoProcessorSetOutputColorSpace1(processor.Get(),DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P601);
            RECT crop{0,0,LONG(c.w),LONG(c.h)};
            vc->VideoProcessorSetStreamSourceRect(processor.Get(),0,TRUE,&crop);
            vc->VideoProcessorSetStreamDestRect(processor.Get(),0,TRUE,&crop);
        }
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC i{};
        i.ViewDimension=D3D11_VPIV_DIMENSION_TEXTURE2D;
        i.Texture2D.ArraySlice=UINT(uintptr_t(gpu->data[1]));
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC o{};
        o.ViewDimension=D3D11_VPOV_DIMENSION_TEXTURE2D;
        sr::ComPtr<ID3D11VideoProcessorInputView> iv;
        sr::ComPtr<ID3D11VideoProcessorOutputView> ov;
        if(FAILED(vd->CreateVideoProcessorInputView(source,formats.Get(),&i,&iv))||
            FAILED(vd->CreateVideoProcessorOutputView(output.tex.Get(),formats.Get(),&o,&ov)))return false;
        D3D11_VIDEO_PROCESSOR_STREAM stream{};
        stream.Enable=TRUE;stream.pInputSurface=iv.Get();
        if(FAILED(vc->VideoProcessorBlt(processor.Get(),ov.Get(),0,1,&stream)))return false;
        context->Flush();
        return true;
    }
    bool decode(bool key,HANDLE target,uint8_t& ack){
        uint32_t n;
        memcpy(&n,mem,sizeof(n));
        if(!n||n>capacity)return false;
        av_packet_unref(pkt);
        if(av_new_packet(pkt,n)<0)return false;
        memcpy(pkt->data,mem+16,n);
        pkt->pts=pkt->dts=pts;
        if(key)pkt->flags|=AV_PKT_FLAG_KEY;
        if(avcodec_send_packet(ctx,pkt)<0||avcodec_receive_frame(ctx,gpu)<0||
           gpu->pts!=pts++||gpu->format!=AV_PIX_FMT_D3D11||
           gpu->width!=int(c.w)||gpu->height!=int(c.h))return false;
        ack=0;
        if(target&&export_sdr(target)){
            av_frame_unref(gpu);
            ack=1;
            return true;
        }
        // The staging frame can have a larger aligned size than the crop.
        if(av_hwframe_transfer_data(cpu,gpu,0)<0)return false;
        const bool ten=cpu->format==AV_PIX_FMT_P010LE;
        if(!ten&&cpu->format!=AV_PIX_FMT_NV12)return false;
        const int pitch=int(c.w)*(ten?2:1);
        if(!cpu->data[0]||!cpu->data[1]||cpu->linesize[0]<pitch||cpu->linesize[1]<pitch||
            cpu->width<int(c.w)||cpu->height<int(c.h))return false;
        auto dst=mem+capacity+16;
        if(!ten){
            for(unsigned p=0;p<2;p++)for(unsigned y=0;y<(c.h>>p);y++){
                memcpy(dst,cpu->data[p]+y*cpu->linesize[p],c.w);
                dst+=c.w;
            }
        }else{
            auto y=reinterpret_cast<uint16_t*>(dst);
            auto u=y+c.w*c.h;
            auto v=u+c.w*c.h/4;
            for(unsigned j=0;j<c.h;j++){
                auto row=reinterpret_cast<const uint16_t*>(cpu->data[0]+j*cpu->linesize[0]);
                for(unsigned i=0;i<c.w;i++)*y++=row[i]>>6;
            }
            for(unsigned j=0;j<c.h/2;j++){
                auto row=reinterpret_cast<const uint16_t*>(cpu->data[1]+j*cpu->linesize[1]);
                for(unsigned i=0;i<c.w;i+=2){*u++=row[i]>>6;*v++=row[i+1]>>6;}
            }
        }
        mem[4]=gpu->color_trc==AVCOL_TRC_SMPTE2084?1:gpu->color_trc==AVCOL_TRC_ARIB_STD_B67?2:0;
        mem[5]=gpu->color_range==AVCOL_RANGE_JPEG;
        mem[6]=ten?10:8;
        mem[7]=gpu->color_primaries==AVCOL_PRI_BT2020&&gpu->colorspace==AVCOL_SPC_BT2020_NCL;
        av_frame_unref(gpu);
        return true;
    }
};
}

int main(){
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_APPLICATION_DIR|LOAD_LIBRARY_SEARCH_SYSTEM32);
    Decoder d;
    if(!d.init())return 1;
    uint8_t ack=0,cmd;
    while(pipe(true,&ack,1)&&pipe(false,&cmd,1)){
        HANDLE target=nullptr;
        if(cmd&0x80){
            if(!pipe(false,&target,sizeof(target)))return 2;
            cmd&=0x7f;
        }
        const bool ok=(cmd==1||cmd==2)&&d.decode(cmd==1,target,ack);
        if(target)CloseHandle(target);
        if(!ok)return 2;
    }
    return 0;
}

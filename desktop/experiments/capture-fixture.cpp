// Standalone Windows fixture. No application hooks, room, network or audio.
#define UNICODE
#include <windows.h>
#include <dwmapi.h>
#include <cstdio>
LRESULT CALLBACK draw(HWND hwnd, UINT msg, WPARAM wp, LPARAM lp){
    if(msg==WM_PRINT && GetProp(hwnd,L"Slow"))Sleep(1900);
    if(msg==WM_TIMER){InvalidateRect(hwnd,nullptr,FALSE);return 0;}
    if(msg==WM_PAINT){
        PAINTSTRUCT ps;
        HDC dc=BeginPaint(hwnd,&ps);
        RECT r;GetClientRect(hwnd,&r);
        const int t=(GetTickCount()/16)%360;
        HBRUSH bg=CreateSolidBrush(RGB(25,43,64));
        FillRect(dc,&r,bg);DeleteObject(bg);
        RECT panel={t,20,t+48,r.bottom-20};
        HBRUSH marker=CreateSolidBrush(RGB(101,222,208));
        FillRect(dc,&panel,marker);DeleteObject(marker);
        EndPaint(hwnd,&ps);return 0;
    }
    return DefWindowProc(hwnd,msg,wp,lp);
}
int main(){
    const wchar_t* names[]={L"SyncNoTitle",L"SyncTool",L"WinUIDesktopWin32WindowClass",L"SyncHung",L"SyncHidden",L"SyncMin",L"SyncProtected",L"SyncCloak"};
    for(int i=0;i<8;++i){
        WNDCLASS wc{};wc.lpfnWndProc=draw;wc.lpszClassName=names[i];wc.hInstance=GetModuleHandle(nullptr);
        if(!RegisterClass(&wc))return 2;
        HWND h=CreateWindowEx(i==1?WS_EX_TOOLWINDOW:0,names[i],i==0?L"":names[i],
            WS_OVERLAPPEDWINDOW,40+(i%4)*420,50+i/4*260,400,230,nullptr,nullptr,wc.hInstance,nullptr);
        if(!h)return 3;
        BOOL cloak=TRUE;
        if(i==3)SetProp(h,L"Slow",(HANDLE)1);
        if(i==6 && !SetWindowDisplayAffinity(h,WDA_EXCLUDEFROMCAPTURE))return 4;
        if(i==7 && FAILED(DwmSetWindowAttribute(h,DWMWA_CLOAK,&cloak,sizeof(cloak))))return 5;
        if(i!=4)ShowWindow(h,i==5?SW_SHOWMINNOACTIVE:SW_SHOWNOACTIVATE);
        SetTimer(h,1,16,nullptr);
    }
    MSG msg{};
    const ULONGLONG start=GetTickCount64();
    while(GetTickCount64()-start<30000){
        while(PeekMessage(&msg,nullptr,0,0,PM_REMOVE)){TranslateMessage(&msg);DispatchMessage(&msg);}
        Sleep(2);
    }
}

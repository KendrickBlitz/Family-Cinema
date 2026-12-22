# 3.10D/E 复现实验

**影院实时运行的模型**只从 32×18 线性亮度读回中估计全局高光增益。每秒最多更新 10 次。暗场、平坦画面和不符合输入要求的场景使用保守统计，切镜和断流重置。模型文件、Python、DirectML 和视频样本均不属于客户端运行依赖。

**完整模型**留在本机做离线参考。请在项目根目录使用隔离环境。测试机为 Python 3.12、PyTorch 2.14 CPU、onnx 1.24、onnxruntime-directml 1.24.4、NumPy 2.5、ml_dtypes 0.7。需要 PATH 中的 FFmpeg、nvidia-smi。依赖可安装到 data/hdr-ai/deps。

- [HDRTVNet++](https://github.com/xiaom233/HDRTVNet-plus/tree/c77ad33a2d186482ef1f4d23990cbf39d8dbd727) 固定提交为 c77ad33，将原始 LF 版 codes/models/modules 下的 Condition_arch、HDRUNet3T1_arch、Ensemble_AGCM_LE_arch、Hallucination_arch、arch_util 五个 Python 文件及 pretrained_models 四个权重置于 data/hdr-ai/src 原始层级。上游代码采用 MIT，保留作者 Hoven Li 及 LICENSE。
- 上游 test_HR.yml 提到的 HG.pth 不在其仓库。HG 独立权重来自 [实时工程](https://github.com/DanHelmy/hdr-realtime-video-pipeline) 指向的[外部公开目录](https://drive.google.com/drive/folders/1l881lbExpBztxOG5YtoLkCH0e3LPC0ps)，放置于 data/hdr-ai/HG_weights.pth。下载权重只用于本地研究，分发许可另行核对。
- teacher.py 校验固定源文件与权重 SHA-256，逐个读取原始数值存储。仅用 pickletools 检查存储名和顺序，无 pickle 反序列化。训练只用固定种子程序生成的 4096 张灰度测试图，不读取用户片段。
- 将一张用于验证的 SDR 画面命名为 data/hdr310/frame.png。下列命令默认输入 1920×1080，按顺序执行以生成各阶段输入。选择其他分辨率时同时指定导出和测量的 --width / --height，宽高须为 8 的倍数。

```powershell
python tools/hdr-ai/train.py
node scripts/hdr-ai-test.mjs
foreach ($n in 'AGCM','LE','Ensemble_AGCM_LE','HR','HG') {
    python tools/hdr-ai/bench.py $n --export
    python tools/hdr-ai/bench.py $n --frames 12
}
```

train.py 以 AGCM 对 SDR 中性灰探针 0.60 和 0.95 的 PQ 映射亮度比为目标，以 3584 张图拟合岭回归，留出 512 张验证。条件网络在 32×18 时会丢失变化，故教师输入先放大至 128×72。实测留出集误差约 0.0180 档，始终输出训练集均值为 0.0193 档。该差异没有证明真实影片的主观提升。只将系数手动同步至 hdrAi.ts，并以额外高亮面积保护限制增益。

bench.py 使用 ONNX opset 17、FP32 和 DirectML，部分算子可能由 CPU 执行。AGCM 用固定相位的三次卷积核生成四分之一分辨率条件图，LE 的输入来自 AGCM，Ensemble_AGCM_LE 和 HR 是各自独立的 AGCM 加 LE 联合权重。HG 使用 HR 的输出，反射填充到 32 的倍数，按每个像素的最大 PQ 分量从 0.75 至 1 线性增加掩码后裁回。该掩码是实验适配，未声称复现上游全部训练预处理。

结果在 data/hdr-ai 下。每个模型独立进程，3 次预热后对同一帧同步运行至少 1.2 秒。meanMs、p95Ms 含输入上传和输出回读，不含上游模型或放映。nits 为从 PQ RGB 按 BT.2020 系数解算的 P1、P50、P95、P99.9 和最大亮度，未做显示器适配。baseline 是模型加载前整卡 GPU 百分比和显存 MiB。cardGpuMean 和 cardMiBMax 为连续推理时整卡均值与峰值。WDDM 进程计数器不可用时为 null。不得将整卡数字当作进程独占值，或把推理速度当成观众银幕帧率。

## 本次 1080p 单帧重复测量

RTX 5070 Ti，帧 120。显存差为整卡峰值减模型加载前读数。整卡每组只有 8～9 个采样，不能用于判断短时峰值或与其他进程分离。

| 阶段 | 重复数 | 平均 / P95 毫秒 | GPU 均值 | 显存差 MiB | 亮度 P99.9 / 最大值，尼特 | 超过 500 尼特面积 |
|---|---:|---:|---:|---:|---:|---:|
| AGCM | 58 | 20.76 / 22.98 | 73.25% | 2299 | 628 / 1138 | 0.2357% |
| LE（接 AGCM） | 24 | 50.48 / 53.79 | 80.75% | 4403 | 681 / 2512 | 0.2721% |
| Ensemble_AGCM_LE | 18 | 69.00 / 74.06 | 84.56% | 4461 | 727 / 2425 | 0.2998% |
| HR | 18 | 68.91 / 74.53 | 83.67% | 4445 | 707 / 2231 | 0.2867% |
| HG（接 HR） | 16 | 75.98 / 81.59 | 84.00% | 4878 | 707 / 2689 | 0.2867% |

HG 只改变了 2,073,600 个像素中的 886 个。极值提高无法证明细节恢复或主观优势。按两次单独运行相加，HR 加 HG 约需 145 毫秒，尚未实测融合执行。未做驱动级算子性能分析或 FP16 优化，不能推广到其他实现。完整模型没有进入在线放映链路。

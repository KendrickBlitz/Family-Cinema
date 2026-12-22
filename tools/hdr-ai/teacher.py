"""HDRTVNet++ lab. Read only known FP32 arrays, never deserialize pickles."""
import hashlib
import pickletools
import sys
import types
import zipfile
from pathlib import Path

LAB = Path(__file__).resolve().parents[2] / "data/hdr-ai"
sys.path.insert(0, str(LAB / 'deps'))
import numpy as np
import torch

# https://github.com/xiaom233/HDRTVNet-plus/tree/c77ad33a2d186482ef1f4d23990cbf39d8dbd727
HASHES = {
    'Hallucination_arch.py': '19FECAFE8EE899622536ECF255EA23B396DF661C46AD0857414AAC619C0CB954',
    'HG_weights.pth': '1CC0ED64D3887B729DD3AF9A6CC938677A192D52F27E937EF7D0A55CDE36AFB6',
    'Condition_arch.py': 'E43A3683E2AA9772A38354AF43CAB29AD6A7ADF07966ADFCB4DD4C852F0109C4',
    'arch_util.py': '98C9806635A2DD06CF567E717663380DCEC2513A4DBD6FE092EE90311B932B29',
    'HDRUNet3T1_arch.py': '6C8245DFF2DA982199E70AFD6A7EA76966F4ACFFE06D49F491E6D9AA0EFE41BC',
    'Ensemble_AGCM_LE_arch.py': 'EC6107FFFCDD903F93457A6EC0D777EA7F652406DE0C18BDB746813735E5ABF2',
    'AGCM.pth': 'CD60200BBCED1856C17F8A96B13CE56CB578DFE08A682AB2676A09BE98066C82',
    'Ensemble_AGCM_LE.pth': '7CB7BE146E5912826DC652C43A8512E47CD58DE46ABDFA200F6E3A7E5B74E040',
    'HR.pth': 'F3817D1BDF1AAA2E4EE7866B44D63BCE023F9786AA0396D12255AF8B0CC69338',
    'LE.pth': 'BC6715C21F08422D6870FF1ED26F715C7852583B4B63C2ED05FB9B8D2CB5D795',
}

def checked(name):
    folder = 'codes/models/modules' if name.endswith('.py') else 'pretrained_models'
    path = LAB / name if name=='HG_weights.pth' else LAB / 'src' / folder / name
    if hashlib.sha256(path.read_bytes()).hexdigest().upper() != HASHES[name]:
        raise ValueError(f'Unexpected file {name}')
    return path

def modules():
    # Use just the four reviewed files. No remote setup, test scripts, or package initializers.
    if 'models.modules.Ensemble_AGCM_LE_arch' not in sys.modules:
        import importlib.util
        for pkg in ('models', 'models.modules'):
            sys.modules[pkg] = types.ModuleType(pkg)
        sys.modules['models'].modules = sys.modules['models.modules']
        for name in ('arch_util', 'Condition_arch', 'HDRUNet3T1_arch', 'Hallucination_arch', 'Ensemble_AGCM_LE_arch'):
            key = 'models.modules.' + name
            spec = importlib.util.spec_from_file_location(key, checked(name + '.py'))
            module = importlib.util.module_from_spec(spec)
            sys.modules[key] = module
            setattr(sys.modules['models.modules'], name, module)
            # Compile only the verified source, ignoring upstream .pyc files.
            exec(compile(checked(name + '.py').read_bytes(), spec.origin, 'exec'), module.__dict__)
    return sys.modules['models.modules'].Ensemble_AGCM_LE_arch

def weights(name, net):
    with zipfile.ZipFile(checked(name + '.pth')) as z:
        keys = [v for op, v, _ in pickletools.genops(z.read('archive/data.pkl'))
                if op.name == 'BINUNICODE' and v not in ('cpu', 'storage')]
        state = net.state_dict()
        for i, (key, tensor) in enumerate(state.items()):
            if keys[2*i:2*i+2] != [key, str(i)]:
                raise ValueError(f'Tensor order mismatch: {key}')
            raw = z.read('archive/data/' + str(i))
            array = np.frombuffer(raw, dtype='<f4').reshape(tensor.shape)
            if not np.isfinite(array).all():
                raise ValueError(key)
            tensor.copy_(torch.from_numpy(array.copy()))
        net.load_state_dict(state, strict=True)
    return net.eval()

def highlights():
    """Legacy HG checkpoint: inspect the two string tables, read flat FP32/int64 storage."""
    net = sys.modules['models.modules'].Hallucination_arch.Hallucination_Generator()
    state = net.state_dict()
    with checked('HG_weights.pth').open('rb') as stream:
        for _ in range(3):
            list(pickletools.genops(stream))
        strings = [v for op,v,_ in pickletools.genops(stream)
                   if op.name=='BINUNICODE' and v not in ('cpu','storage')]
        ids = [v for op,v,_ in pickletools.genops(stream) if op.name=='BINUNICODE']
        if strings[:2*len(ids):2] != list(state.keys()) or len(set(ids))!=len(state):
            raise ValueError('Unexpected HG keys')
        tensors = dict(zip(strings[1:2*len(ids):2],state.values()))
        for key in ids:
            tensor = tensors[key]
            if int.from_bytes(stream.read(8),'little')!=tensor.numel():
                raise ValueError('Unexpected HG array size')
            dtype = '<i8' if tensor.dtype==torch.int64 else '<f4'
            raw = stream.read(tensor.numel()*tensor.element_size())
            array = np.frombuffer(raw,dtype=dtype).reshape(tensor.shape)
            if not np.isfinite(array).all():
                raise ValueError(key)
            tensor.copy_(torch.from_numpy(array.copy()))
        if stream.read(1):
            raise ValueError('Unexpected residual HG data')
    return net.eval()

class Teacher(torch.nn.Module):
    def __init__(self, name):
        super().__init__()
        m = modules()
        if name == 'HG':
            self.net = highlights()
            self.name = name
            return
        elif name == 'AGCM':
            net = m.ConditionNet(cond_c=6)
        elif name == 'LE':
            net = m.HDRUNet3T1(nf=32, weighting_network=False)
        else:
            net = m.Ensemble_AGCM_LE()
        self.net = weights(name, net)
        self.name = name
        # At exactly 4x decimation, every align_corners=False sampling
        # point is at phase .5. This static cubic kernel avoids a dynamic
        # Resize op falling off the DirectML graph.
        kernel = torch.tensor([-3.,19.,19.,-3.]) / 32
        self.register_buffer('kernel',torch.outer(kernel,kernel).expand(3,1,4,4).contiguous())

    def forward(self, x):
        if self.name == 'HG':
            h,w=x.shape[-2:]
            padded=torch.nn.functional.pad(x,(0,(-w)%32,0,(-h)%32),mode='reflect')
            mask=((padded.amax(1,keepdim=True)-.75)*4).clamp(0,1)
            return self.net([padded,mask])[:,:,:h,:w]
        condition = x if self.name == 'LE' else torch.nn.functional.conv2d(
            x, self.kernel, stride=4, groups=3)
        return self.net([x, condition])[0]

if __name__ == '__main__':
    torch.set_num_threads(3)
    with torch.inference_mode():
        for key in ('AGCM', 'LE', 'Ensemble_AGCM_LE', 'HR'):
            model = Teacher(key).eval()
            x = torch.linspace(0, 1, 256).expand(1, 3, 144, 256)
            print(key, model(x)[0, 0, 72, ::50])

"""Fit a tiny global gain regressor from synthetic grey scenes. Never reads user clips."""
from teacher import Teacher, np, torch

def scenes(n):
    g = torch.Generator().manual_seed(73)
    def rand(*s):
        return torch.rand(*s, generator=g)
    base = rand(n,1,1,1) ** 3
    coarse = torch.nn.functional.interpolate(rand(n,1,4,6),size=(18,32),mode='bilinear')
    grad = base * (.3+coarse*1.4) + rand(n,1,1,1)**2*rand(n,1,18,32)*.35
    lights = rand(n,1,18,32)<rand(n,1,1,1)**4*.3
    return torch.where(lights, rand(n,1,18,32)*.45+.55,grad).clamp(0,1)

@torch.no_grad()
def labels(images):
    # AGCM has a pointwise colour transform and a separate condition input.
    # Evaluate fixed neutral code probes under each scene, avoiding a full HD pass.
    agcm = Teacher('AGCM').eval().net
    probes = torch.tensor([.6,.95]).expand(len(images),3,1,2)
    # The condition CNN reduces spatial extent by 32. At 32x18 its final
    # pooling collapses the normalized features and loses scene variation.
    cond = torch.nn.functional.interpolate(images, scale_factor=4, mode='bilinear')
    pq = agcm([probes, cond.expand(-1,3,-1,-1)**(1/2.4)])[0]
    z = pq.clamp(0,1)**(32/2523)
    rgb = ((z-3424/4096).clamp(min=0)/(2413/128-2392/128*z))**(16384/2610)*10000
    l = (rgb*torch.tensor([.2627,.6780,.0593]).view(1,3,1,1)).sum(1).flatten(1)
    return torch.log2(l[:,1]/l[:,0].clamp(min=1)).numpy()

def features(x):
    mean = x.mean((1,2,3))
    sd = x.std((1,2,3),unbiased=False)
    edge = (x[:,:,:,1:]-x[:,:,:,:-1]).abs().mean((1,2,3))
    bright = (x-.6).clamp(min=0).mean((1,2,3))
    return torch.stack([torch.ones_like(mean),mean,sd,edge,bright,mean*mean,edge*sd,sd*sd],1).numpy()

if __name__ == '__main__':
    torch.set_num_threads(3)
    images = scenes(4096)
    X = features(images)
    y = np.concatenate([labels(k) for k in images.split(64)])
    train = slice(0,3584)
    test = slice(3584,None)
    coef = np.linalg.solve(X[train].T@X[train]+.03*np.eye(X.shape[1]),X[train].T@y[train])
    print('coef',coef,'reference',y[train].mean(),'std',y[train].std())
    print('held-out RMSE',np.mean((X[test]@coef-y[test])**2)**.5,'mean-only',
          np.mean((y[train].mean()-y[test])**2)**.5)

# Rebuild the original wooden model-house throw. No source samples needed.
from pathlib import Path
import math
import random
import subprocess
from array import array

rate = 48000
wave = [0.] * int(.93*rate)
rng = random.Random(335)
for i in range(int(.34*rate)):
    t = i/rate
    env = math.sin(math.pi*t/.34)**2
    wave[i] = env*(.044*rng.uniform(-1,1)+.095*math.sin(math.tau*(365*t+670*t*t)))
for delay, pitch, strength in [(.275,392,.84),(.371,494,.61),(.472,587,.55),(.568,784,.48)]:
    for j in range(int(rate*.34)):
        t=j/rate
        impact=.18*rng.uniform(-1,1)*math.exp(-t*260)
        for f,level,decay in [(108,.28,32),(pitch,.35,21),(pitch*2.71,.12,60),(pitch*4.15,.062,85)]:
            impact+=level*math.exp(-t*decay)*math.sin(math.tau*f*t)
        wave[int(delay*rate)+j]+=impact*strength*min(1,j/32)
gain=19600/max(map(abs,wave))
pcm=array('h',(round(x*gain) for x in wave))
target=Path(__file__).resolve().parents[1]/'web/src/assets/throw-house.mp3'
subprocess.run(['ffmpeg','-v','error','-y','-f','s16le','-ar',str(rate),'-ac','1',
                '-i','-','-b:a','112k',str(target)], input=pcm.tobytes(),check=True)

import type {Kit} from './jerseyCuts';

type Ink=string|CanvasGradient;
type Pen=CanvasRenderingContext2D;

// Shared half atlas: x=0 front centre, 128 side seam, 256 spine.
// The last 66 rows are a separate island for the sleeve.
export function paintFabric(c:Pen,id:string,kit:Kit){
  const [collar,side,edge,,bands,body]=kit;
  const ink=kit[6];
  function path(d:string,color:Ink,width=0,alpha=1){
    const p=new Path2D(d);
    c.globalAlpha=alpha;
    if(width){
      c.strokeStyle=color;c.lineWidth=width;c.stroke(p);
    }else{
      c.fillStyle=color;c.fill(p);
    }
    c.globalAlpha=1;
  }
  function wash(top:string,bottom:string,y=18,end=175){
    const g=c.createLinearGradient(0,y,0,end);
    g.addColorStop(0,top);g.addColorStop(1,bottom);
    return g;
  }
  const flank='M91 43Q80 103 60 184H190Q166 103 165 43Z';
  const raglan='M35 0L92 65 74 190H182L164 65 221 0Z';
  const seam='M28 7Q72 25 95 73M228 7Q184 25 161 73';
  const panel='M58 0L93 54 73 176M198 0L163 54 183 176';
  let sleeve:Ink=body;
  let armArt=()=>{};
  function stripes(color:string){
    for(let i=0;i<3;i++)path('M32 '+(9+i*6)+'Q126 '+(31+i*6)+' 224 '+(8+i*6),color,3.5);
    armArt=()=>{
      for(let i=0;i<3;i++)path('M0 '+(199+i*5)+'Q132 '+(212+i*5)+' 256 '+(198+i*5),color,2.9);
    };
  }
  function waves(x:number,y:number,color:Ink,alpha:number){
    for(let i=0;i<6;i++){
      path('M'+x+' '+(y+i*5)+'q-20 -23 -37 -9t-39 7t-32 -3',color,1.9,alpha);
    }
  }
  function rings(x:number,y:number,color:string){
    c.save();c.translate(x,y);c.scale(1,1.24);
    for(let i=0;i<9;i++){
      c.beginPath();c.arc(0,0,22+i*7,0,Math.PI*2);
      c.strokeStyle=color;c.lineWidth=i%3===0?4:1.7;c.stroke();
    }
    c.restore();
  }
  function scales(color:string){
    for(let i=-1;i<12;i++)for(let j=-1;j<11;j++){
      const x=23*i+11*(j%2);
      path('M'+x+' '+j*18+'q1 9 12 15Q'+(x+23)+' '+(j*18+9)+' '+(x+24)+' '+(j*18),color,1.4,.19);
    }
  }
  c.fillStyle=body;c.fillRect(0,0,256,256);
  c.save();c.beginPath();c.rect(0,0,256,188);c.clip();
  switch(id){
    case 'val-edg':{
      // White magnolia: the pink petals run up from the waist, leaving the yoke clear.
      const pink=wash('#ffe9ef','#e389a7',-93,5);
      for(const x of [88,173]){
        c.save();c.translate(x,162);
        for(let j=-3;j<=2;j++){
          c.save();c.rotate(j*.4);
          path('M0 6Q-33 -33 -4 -94Q20 -34 0 6',pink,0,.88);
          path('M0 5Q-7 -37 -4 -83',edge,1.6,.9);c.restore();
        }
        c.restore();
      }
      path(seam,edge,1.8);
      sleeve=wash(body,'#f1b5ca',201,250);
      armArt=()=>path('M15 211Q122 222 213 244L148 239Z',edge);
      break;
    }
    case 'val-blg':
      path(raglan,side,0,.32);
      for(const i of [0,1,2]){
        path('M'+(46+i*9)+' 0l37 43 -24 69 22 -14 -36 88',i===1?edge:side,3.4);
        path('M'+(210-i*9)+' 0l-37 43 24 69 -22 -14 36 88',side,2.2,.6);
      }
      armArt=()=>{path('M14 203L214 241 59 225Z',side);path('M36 230L215 245 33 237Z',edge)};
      break;
    case 'val-prx':
      // Curved vertebral columns and tapering ribs on both panels.
      for(const x of [108,176]){
        c.save();c.translate(x,25);if(x>128)c.scale(-1,1);
        path('M0 -27Q-61 14 -36 60T-55 164',side,5,.88);
        for(let i=0;i<12;i++){
          const y=i*13-3,dx=-29-10*Math.sin(i*.66);
          path('M'+dx+' '+y+'l-7 -3 -3 8 9 2Z','#429ad1',0,.78);
          path('M'+dx+' '+y+'q-32 2 -41 31q14 -24 40 -25Z',side,0,.85);
          path('M'+dx+' '+y+'q30 -7 49 19q-26 -18 -50 -14Z','#367eb5',0,.74);
        }
        c.restore();
      }
      // A jaw and teeth interrupt the rib pattern on the sleeves.
      armArt=()=>{
        path('M27 216L70 200 142 213 210 233 187 237 128 226 65 221 57 230Z',side);
        path('M58 211L83 205 103 216 76 215Z',body);
        for(let j=0;j<8;j++)path('M'+(84+j*13)+' '+(219+j*2)+'l11 1 -9 6Z',side);
        path('M48 227L167 246 85 238Z',side);
      };
      break;
    case 'val-t1':
      path('M33 0L90 59 56 185H200L166 59 223 0',side);
      path('M25 0L83 62 48 186M231 0L173 62 208 186',edge,3.6);
      sleeve=side;
      armArt=()=>{path('M0 195L161 195 211 220 0 210Z',body);path('M30 215L219 226',edge,2.8)};
      break;
    case 'val-sen':
      path('M49 0Q98 33 80 91L47 186H209L176 91Q158 33 207 0',side);
      path('M85 62L61 149 105 104ZM171 62L195 149 151 104Z','#a30f27');
      for(let i=0;i<6;i++)path('M0 '+(75+i*14)+'l61 -27M256 '+(75+i*14)+'l-61 -27','#791228',1.5,.3);
      armArt=()=>path('M0 216L160 247H0Z',side);
      break;
    case 'val-fnc':case 'lol-fnc':
      rings(256,93,'#392b2b');
      path('M75 0Q132 84 45 182H211Q124 84 181 0',side);
      path('M84 32Q116 99 48 177M172 32Q140 99 208 177',edge,3);
      path('M32 0Q105 52 55 162L77 85 48 26Z M224 0Q151 52 201 162L179 85 208 26Z',edge);
      armArt=()=>{rings(94,230,side);path('M26 248L165 231 241 219 144 238Z',edge)};
      break;
    case 'lol-g2':{
      // Prestige: only the side gussets fade to pink. The sleeves end in black.
      const piping='#dfa7b6';
      const front='M19 27C45 36 76 53 74 74C73 116 44 137 54 177';
      const rear='M241 12C213 27 181 46 182 74C183 116 212 137 202 177';
      const gusset=wash(side,'#d69aaa',110,171);
      path('M74 74C73 116 44 137 54 177H202C212 137 183 116 182 74L163 55H73Z',gusset);
      path('M42 0L83 16Q66 34 85 65Q71 46 59 46Q71 29 42 0Z M214 0L173 16Q190 34 171 65Q185 46 197 46Q185 29 214 0Z',side);
      path('M34 34L93 8M222 23L163 5',side,2);
      path(front+' '+rear,piping,1.55);
      path('M0 30Q30 30 43 9M256 12H216',side,10);
      armArt=()=>{
        path('M0 228L128 218L256 228',side,2);
        path('M0 239Q128 233 256 239V256H0Z',side);
      };
      break;
    }
    case 'val-g2':case 'g2':{
      path(raglan,side);
      path(panel,edge,2.2);
      for(let y=16;y<195;y+=18){
        path('M0 '+y+'l35 -11 39 16 -35 -8 -39 11Z M256 '+y+'l-38 -11 -38 16 38 -8 38 11Z','#360d19',0,.3);
      }
      sleeve=side;
      armArt=()=>{
        path('M0 195L184 224 109 222 147 236 0 210',body);
        path('M21 201L202 242',edge,2);
      };
      break;
    }
    case 'liquid':case 'val-tl':
      path('M28 0Q101 49 73 112L60 188H196L183 112Q155 49 228 0',side);
      path('M28 7Q100 50 70 120L56 188M228 7Q156 50 186 120L200 188',edge,2.3);
      for(let i=1;i<6;i++)path('M'+i*11+' 13v170M'+(256-i*11)+' 13v170','#48689a',1,.37);
      sleeve=side;
      armArt=()=>{path('M0 210Q89 218 210 236V195H0',body);path('M2 210Q89 218 210 236',edge,2.2)};
      break;
    case 'lol-tes':
      path(raglan,side);path(panel,edge,2.4);
      for(let x=80;x<=202;x+=45)for(let y=111;y<193;y+=33){
        path('M'+x+' '+y+'q-26 10 -29 -4t15 -7q18 -25 28 0q29 -6 10 9l-40 6',edge,2,.65);
      }
      sleeve=side;armArt=()=>waves(176,219,'#ffe7a1',.9);
      break;
    case 'lol-jdg':
      path('M32 0L108 48 80 121 40 187H216L176 121 148 48 224 0',side);
      path('M40 0L90 38 48 189H208L166 38 216 0',body);
      path('M32 0L85 38 66 107 51 144M224 0L171 38 190 107 205 144',edge,2.7);
      armArt=()=>{path('M0 195H256L54 222 141 199 0 215',side);path('M0 221L112 211 55 218 164 216 0 229',edge)};
      break;
    case 'lol-wbg':
      path('M53 0L84 49 63 117 36 187H220L193 117 172 49 203 0',side);
      for(let x=98;x<=158;x+=15)path('M'+x+' 6l-37 162',edge,4,.85);
      path(panel,edge,2);
      sleeve=body;
      armArt=()=>{path('M0 195H256L0 228',side);path('M4 231L209 204',edge,2.7)};
      break;
    case 'lol-edg':
      for(let i=0;i<6;i++){
        path('M'+(25+i*11)+' 0L'+(82+i*6)+' 79L'+(22+i*12)+' 174L'+(72+i*6)+' 79Z',i===2?edge:side,0,.68);
        path('M'+(231-i*11)+' 0l-44 89 38 78 -46 -78Z',side);
      }
      path(seam,edge,2);
      sleeve=side;armArt=()=>path('M15 199L205 244 62 217 87 232Z',edge);
      break;
    case 'lol-t1':
      for(let i=0;i<11;i++)for(let j=-1;j<9;j++){
        const d='M'+(i*26)+' '+j*26+'l13 13 -13 13 -13 -13Z';
        path(d,side,0,.52);path(d,'#ffffff',1.5,.86);
      }
      path('M25 9L100 47M231 9L156 47','#c1a16a',1.8);
      sleeve=wash(body,'#e7d9c0',210,248);
      armArt=()=>path('M0 244H256','#bf9c60',2);
      break;
    case 'lol-gen':case 'lol-hle':
      for(let j=0;j<6;j++){
        const y=7+j*31;
        path('M113 '+y+'l-39 24 7 -11 -52 10 69 -27ZM143 '+y+'l42 26 -6 -12 50 8 -63 -26Z',side,0,id==='lol-gen' ? .8 : .46);
        if(id==='lol-gen')path('M100 '+y+'l-36 9 -17 8',edge,1.8);
      }
      if(id==='lol-hle'){
        path(raglan,side);path(panel,body,5);path('M35 0L92 54 25 13Z',ink);
        armArt=()=>path('M0 196H256V226L154 217 193 228 0 208',side);
      }else armArt=()=>path('M0 226L130 199 90 218 200 214 78 228 109 211Z',edge);
      break;
    case 'furia':case 'fut':
      if(id==='furia'){
        // Tonal panther spots, kept faint underneath the gold print.
        for(let i=-1;i<7;i++)for(let j=0;j<9;j++){
          const x=i*18+Math.sin(j+i)*7;
          path('M'+x+' '+(j*23+i%2*10)+'q-8 -15 6 -10l-5 1 7 2 -6 6 1 -5Z','#706247',0,.29);
        }
      }else{
        path('M55 0L96 37 71 185H185L160 37 201 0',side);
        path('M72 0L86 90 53 185M184 0L170 90 203 185',edge,1.6);
      }
      stripes(edge);
      break;
    case 'mouz':
      for(let x=4;x<256;x+=10)path('M'+x+' 0v187',side,1,.55);
      path('M83 38L66 188H190L173 38',side,0,.68);
      armArt=()=>path('M25 206L162 215 205 235 171 222 73 219Z',side);
      break;
    case 'spirit':
      scales(side);
      for(const x of [96,193]){
        c.save();c.translate(x,157);if(x>128)c.scale(-1,1);
        path('M26 11Q-42 -19 -12 -72L-39 -58L-28 -87L-52 -124L-20 -100L-19 -128L-10 -97L8 -110L-2 -75L-18 -61Q-34 -33 26 11','#3b4b60',0,.56);
        path('M23 23Q-46 -2 -32 -46L-53 -11Q-45 -32 -57 -54Q-65 -13 23 23',side);
        path('M-42 -98L-33 -88 -18 -87 -32 -85Z',body);
        c.restore();
      }
      armArt=()=>waves(182,219,'#334358',.73);
      break;
    case 'vitality':
      for(let y=22;y<195;y+=13)path('M0 '+y+'l85 -36M256 '+y+'l-85 -36','#393736',2,.6);
      path('M44 0L104 29 80 54 61 35M212 0L152 29 176 54 195 35',side);
      path('M104 61L69 105 89 96 41 175 116 113V188H145V106L216 172 174 96 195 105 152 61',side);
      armArt=()=>{path('M0 201H256L86 216 155 207 0 215Z',edge);path('M34 239L159 218',edge,3)};
      break;
    case 'falcons':
      path(flank,side);
      path(seam,edge,2);path('M103 53L67 176M153 53L189 176',edge,2);
      for(let i=0;i<7;i++)path('M49 '+(81+i*14)+'l-45 44 17 -8 31 -37Z M210 '+(81+i*14)+'l45 44 -17 -8 -31 -37Z',edge,0,.085);
      sleeve=side;armArt=()=>path('M8 204L168 224 225 239',edge,2);
      break;
    case 'aurora':{
      for(let x=4;x<256;x+=11)path('M'+x+' 0v188M0 '+x+'h256',side,1.1);
      function web(x:number,y:number){
        c.save();c.translate(x,y);
        for(let i=0;i<8;i++){
          c.rotate(.81);
          path('M0 0Q9 14 32 42L17 14 42 31 47 47',edge,1.4,.7);
          path('M32 42L-2 24 17 14M0 0L17 14 4 30',edge,.9,.6);
          path('M16 12h3v4h-3Z',ink);
        }
        c.restore();
      }
      web(95,82);web(176,99);web(73,154);web(225,163);
      armArt=()=>{web(63,217);web(173,234)};
      break;
    }
    case 'betboom':
      path('M30 0L103 59 153 59 226 0','#34333a');
      path(seam,side,3);
      sleeve='#ede9e4';
      armArt=()=>{
        for(let i=-1;i<9;i++){
          path('M'+i*36+' 195l20 31 -22 27h23l23 -27 -20 -31Z',i%2?side:body);
        }
      };
      break;
    case 'navi':
      path(flank,side);
      path('M65 0L113 42 88 51Z M191 0L143 42 168 51Z','#2860bc');
      for(let j=0;j<5;j++){
        const y=88+j*25;
        path('M100 '+y+'l-66 38 24 -22 -23 7 51 -37ZM156 '+y+'l66 38 -24 -22 23 7 -51 -37Z',side);
        path('M38 '+y+'l59 -12 -4 15 -27 9 10 -10Z M218 '+y+'l-59 -12 4 15 27 9 -10 -10Z',body);
      }
      armArt=()=>path('M45 197L217 227 134 225 191 243 96 220 161 220Z',side);
      break;
    case 'mongolz':
      for(let i=0;i<7;i++){
        path('M'+(35+i*9)+' 184q46 -44 12 -76t19 -64q-29 28 -7 52t-24 88Z',i%2?side:edge,0,i%2?.82:.55);
        path('M'+(221-i*9)+' 184q-46 -44 -12 -76t-19 -64q29 28 7 52t24 88Z',side);
      }
      path(seam,edge,2);
      armArt=()=>{waves(150,232,edge,.8);waves(235,215,side,.9)};
      break;
    case 'nemiga':
      path('M0 15L78 0H150L89 50 112 42 23 98 43 70 0 87Z',side);
      path('M0 85L65 52 58 66 165 0V46L68 75 0 98Z',edge);
      for(let i=0;i<5;i++)path('M165 '+(26+i*6)+'l-144 74',i%2?side:edge,1.6);
      armArt=()=>{path('M0 195H249L104 224 152 212 0 247Z',edge);path('M52 194L152 194 71 213 119 207 34 223Z',side)};
      break;
    case '1win':
      path(raglan,side);path(raglan,edge,2);
      path('M27 9L80 65 65 175M229 9L176 65 191 175',side,2);
      sleeve=side;
      armArt=()=>{path('M0 202L128 222 256 202V195H0Z',body);path('M0 207L128 226 256 207',edge,3)};
      break;
    case 'parivision':
      for(let j=-1;j<9;j++)for(let i=-1;i<7;i++){
        const x=i*41+j%2*17;
        path('M'+x+' '+j*25+'h41l-19 25h-41Z',i%2?edge:side,0,(j+i)%3===0 ? .65 : .22);
        path('M'+x+' '+j*25+'h24l-13 13Z','#8cf0fa',0,.55);
      }
      path(raglan,side);path(raglan,'#ff86ad',1.6);
      sleeve=side;armArt=()=>path('M21 216H179L133 235H82L105 224H24Z',edge);
      break;
    case 'legacy':
      path(raglan,side);path(panel,edge,2);
      for(let i=0;i<5;i++)path('M0 '+(178-i*10)+'l82 -53M256 '+(178-i*10)+'l-82 -53','#ac8423',3,.27);
      sleeve=side;armArt=()=>path('M0 196Q145 249 256 196V195H0',body);
      break;
    case 'nip':
      path(seam,edge,1.8);
      for(let i=-1;i<9;i++){
        path('M'+(i*36)+' 0l-45 74 39 -23 -64 99 58 -34 -34 72',side,6);
      }
      sleeve=side;armArt=()=>path('M0 205L119 221 166 212 236 242',edge,1.8);
      break;
    case 'mibr':
      path('M0 0H256V41L195 21 155 38 128 42 101 38 61 21 0 41Z',side);
      for(let i=0;i<6;i++)path('M0 '+(21+i*28)+'l51 14 39 -13M256 '+(21+i*28)+'l-51 14 -39 -13',side,4);
      armArt=()=>path('M9 197L104 213 61 215 141 235 35 221 82 215Z',edge);
      break;
    case '9z':
      path(flank,side);
      for(let i=0;i<6;i++)path('M'+(22+i*10)+' 0l34 77 -24 -9 32 108M'+(234-i*10)+' 0l-34 77 24 -9 -32 108',edge,2,.44);
      sleeve=wash(body,side,207,250);armArt=()=>path('M70 241L168 202 147 219 212 212Z',edge);
      break;
    case 'eternal-fire':
      scales(side);
      for(let i=0;i<5;i++){
        path('M'+(32+i*13)+' 182q-19 -27 6 -54t-6 -70q43 40 15 78t8 53Z',edge,0,.14+i*.045);
        path('M'+(224-i*13)+' 182q19 -27 -6 -54t6 -70q-43 40 -15 78t-8 53Z',side);
      }
      path(seam,edge,1.5);armArt=()=>waves(163,226,edge,.6);
      break;
    case '100-thieves':
      for(let i=0;i<12;i++)path('M0 '+i*16+'l40 -10 43 12 45 -13 45 13 43 -12 40 10',side,3,.29);
      path('M0 77H256V127H0Z',side);
      path('M0 71H256M0 133H256',side,2.6);
      armArt=()=>path('M0 222H256V245H0Z',side);
      break;
    case 'astralis':
      for(let i=0;i<15;i++)for(let j=0;j<14;j++){
        const k=(i*57+j*73+i*j*31)%23;
        path('M'+i*18+' '+j*14+'h19v8h-6v12h-15Z',side,0,k<9 ? .93 : .22);
      }
      armArt=()=>{for(let i=0;i<9;i++)path('M'+i*30+' '+(200+i%3*7)+'h33v18h-17v14h-16Z',side)};
      break;
    case 'faze':
      path('M46 0H210L172 59 210 184H46L84 59Z',side);
      path('M65 0L103 70 66 184H190L153 70 191 0Z',body);
      for(let i=0;i<15;i++)for(let j=0;j<11;j++){
        const n=(i*29+j*7+i*j)%17;
        if(n<10)path('M'+i*17+' '+j*18+'h24v10h-9v9h-15Z',n<3?side:'#70303a',0,.36);
      }
      armArt=()=>path('M0 198L189 225 132 225 192 241 0 215Z',edge);
      break;
    case 'big':
      path(raglan,side);
      for(let i=0;i<7;i++)path('M0 '+i*21+'Q78 85 57 180 M256 '+i*21+'Q178 85 199 180','#6da9df',2,.48);
      path(raglan,edge,2);
      sleeve=side;armArt=()=>path('M0 209Q100 201 256 239',edge,2.6);
      break;
    case 'b8':
      path(raglan,side);path(panel,edge,1.6);
      for(let i=1;i<7;i++)path('M'+(i*10)+' 0v188M'+(256-i*10)+' 0v188','#555763',1,.42);
      armArt=()=>path('M36 236Q125 214 211 235',edge,2);
      break;
    default:throw new Error('Missing kit artwork: '+id);
  }
  // Neck seam is visible below the avatar's chin. Keep the upper back clear.
  if(collar==='polo'){
    path('M0 8H52L33 48 9 27 0 49Z',side);
    path('M0 48L9 27 33 48 52 8',edge,2.5);
    path('M0 42V68',side,4);
  }else if(collar==='crew'){
    path('M0 30Q30 30 43 9',edge,5);
  }else{
    path('M0 46L44 6',body,10);
    path('M0 46L44 6',edge,3);
    if(collar==='zip')path('M0 27V72',edge,2);
  }
  c.restore();
  c.fillStyle=sleeve;c.fillRect(0,190,256,66);
  c.save();c.beginPath();c.rect(0,193,256,60);c.clip();
  armArt();
  if(bands===2)path('M0 243H256',edge,2);
  c.restore();
}

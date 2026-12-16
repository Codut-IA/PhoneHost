'use strict';
// Paisagem estática, redesenhada só quando o tamanho da seção muda.
function paintSky(canvas) {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (!w || !h) return;
  const mobile = w <= 760;
  const scale = Math.min(window.devicePixelRatio || 1, 2, 2100 / w);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext('2d', {alpha:false});
  ctx.scale(scale,scale);
  let seed = 1087;
  function random() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  }
  const radius = mobile ? Math.min(w * .205,104) : Math.min(w * .109,h * .26,186);
  const cx = mobile ? w * .691 : w * .772;
  const cy = mobile ? h - radius * 1.46 : h * .446;
  function glow(x,y,r,base) {
    const halo = ctx.createRadialGradient(x,y,0,x,y,r);
    halo.addColorStop(0,base);
    halo.addColorStop(1,'transparent');
    ctx.fillStyle = halo;
    ctx.fillRect(x-r,y-r,r*2,r*2);
  }
  ctx.fillStyle = '#090911';
  ctx.fillRect(0,0,w,h);
  glow(cx,cy,radius*4.7,'#36217a');
  glow(cx,cy+radius*.48,radius*2.6,'#6231bc');
  glow(cx,cy+radius*.28,radius*1.6,'#b083f6');
  for (let i=0;i<w*h/1220;i++) {
    const x = w*random(), y = h*random();
    ctx.fillStyle = 'rgba(224,216,255,' + (.18 + random()*.57) + ')';
    const size = .4 + random()*1.05;
    ctx.beginPath();
    ctx.arc(x,y,size*.6,0,Math.PI*2);
    ctx.fill();
  }
  function star(x,y,r) {
    glow(x,y,r*2.2,'#b494ffcc');
    ctx.fillStyle = '#faf8ff';
    ctx.beginPath();
    ctx.moveTo(x-r,y);
    ctx.quadraticCurveTo(x,y,x,y-r*1.24);
    ctx.quadraticCurveTo(x,y,x+r,y);
    ctx.quadraticCurveTo(x,y,x,y+r*1.24);
    ctx.quadraticCurveTo(x,y,x-r,y);
    ctx.fill();
  }
  function orbit(r,slope,start,end,alpha) {
    ctx.strokeStyle = 'rgba(197,177,255,' + alpha + ')';
    ctx.lineWidth = .8;
    ctx.beginPath();
    ctx.ellipse(cx,cy,radius*r,radius*r*.255,slope,start,end);
    ctx.stroke();
  }
  orbit(1.76,-.40,Math.PI,Math.PI*2,.36);
  orbit(2.23,-.40,Math.PI,Math.PI*2,.13);
  const disk = ctx.createLinearGradient(cx-radius*.6,cy-radius,cx+radius*.45,cy+radius*.95);
  disk.addColorStop(0,'#fff3ff');
  disk.addColorStop(.13,'#e3cbff');
  disk.addColorStop(.42,'#b78aff');
  disk.addColorStop(.78,'#7d45e9');
  disk.addColorStop(1,'#552aca');
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx,cy,radius,0,Math.PI*2);
  ctx.fillStyle=disk;
  ctx.fill();
  ctx.clip();
  glow(cx-radius*.58,cy-radius*.5,radius*1.14,'#fff1ff8c');
  ctx.fillStyle='#fdf5ff14';
  for(let n=0;n<radius*radius*.6;n++) {
    ctx.fillRect(cx+radius*(2*random()-1), cy+radius*(2*random()-1),.85,.85);
  }
  ctx.restore();
  orbit(1.76,-.40,0,Math.PI,.66);
  orbit(2.23,-.40,0,Math.PI,.21);
  for (const [dx,dy,size] of [[-1.49,-.6,4.3],[-1.96,.45,2.6],[1.37,-1.1,5.2],[.63,-1.31,2.2],[-.91,-1.24,2.8],[1.6,-.76,3]]) {
    star(cx+radius*dx,cy+radius*dy,size);
  }
  // Cada encosta combina linhas de nível com uma silhueta contínua.
  const bands = [
    [ .47, .21, .75, 5.9,'#9974ec','#442591','#cfabff'],
    [ .70, .26, .10, 6.8,'#7643da','#281659','#b28aff'],
    [ .98, .39, .31, 4.1,'#4d2baf','#19103c','#b594ff'],
    [1.17, .46, .81, 4.8,'#41238f','#100e2a','#9966ff'],
    [1.56, .51, .21, 4.2,'#211556','#0b0a18','#7852de']
  ];
  for (const [level,amplitude,phase,frequency,top,bottom,edge] of bands) {
    const ridge = (x,t) => {
      const u=(x-cx)/radius;
      const wave=Math.sin(u*frequency*.49+phase*7+t*.92) + .22*Math.sin(u*4.2+phase*17-t*1.7) + .07*Math.sin(u*8+phase*6+t*4);
      const fall = mobile ? -.13*u : Math.max(0,-u-1)*.35;
      return cy+radius*(level+fall+amplitude*wave+t);
    };
    function line(t) {
      ctx.beginPath();
      for(let x=-5;x<w+6;x+=4) ctx.lineTo(x,ridge(x,t));
    }
    const gradient=ctx.createLinearGradient(0,cy+(level-amplitude)*radius,0,cy+(level+.81)*radius);
    gradient.addColorStop(0,top);
    gradient.addColorStop(.88,bottom);
    line(0);
    ctx.lineTo(w+8,h+4);
    ctx.lineTo(-6,h+4);
    ctx.fillStyle=gradient;
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle=edge;
    for(let n=0;n<52;n++) {
      const t=(n/37)**1.35;
      ctx.globalAlpha = n===0 ? .93 : (.56 - t*.37) * (level>.9 ? .95 : .72);
      ctx.lineWidth=n===0 ? 2 : .7;
      line(t);
      ctx.stroke();
    }
    ctx.restore();
  }
  const shade=ctx.createLinearGradient(0,h-radius*.82,0,h);
  shade.addColorStop(0,'#09091100');
  shade.addColorStop(1,'#090911');
  ctx.fillStyle=shade;
  ctx.fillRect(0,0,w,h);
  const fade=mobile ? ctx.createLinearGradient(0,h-radius*4.2,0,h-radius*2.33) : ctx.createLinearGradient(w*.12,0,w*.68,0);
  fade.addColorStop(0,'#090911');
  fade.addColorStop(.48,'#090911db');
  fade.addColorStop(1,'#09091100');
  ctx.fillStyle=fade;
  ctx.fillRect(0,0,w,h);
}
const canvas = document.querySelector('.landscape');
if (canvas) {
  let redraw;
  const resize = new ResizeObserver(() => {
    cancelAnimationFrame(redraw);
    redraw=requestAnimationFrame(() => paintSky(canvas));
  });
  resize.observe(canvas);
}

const assert = require('node:assert/strict');
const { once } = require('node:events');

module.exports = async function checkFullscreen(port) {
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  const socket = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  async function call(method, params = {}) {
    socket.send(JSON.stringify({ id: ++id, method, params }));
    for (;;) {
      const [event] = await once(socket, 'message', { signal: AbortSignal.timeout(8000) });
      const reply = JSON.parse(event.data);
      if (reply.id !== id) continue;
      if (reply.error || reply.result.exceptionDetails)
        throw Error(JSON.stringify(reply.error || reply.result.exceptionDetails));
      return reply.result.result?.value;
    }
  }
  const evaluate = (expression) =>
    call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  try {
    await call('Page.bringToFront');
    await evaluate(
      "document.addEventListener('click',()=>document.querySelector('main').requestFullscreen(),{once:true,capture:true})"
    );
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, x: 20, y: 20, button: 'left', clickCount: 1 });
    }
    const pixels = await evaluate(`(async()=>{
      const main = document.querySelector('main'), video = main.querySelector('video');
      const start = video.currentTime;
      for(let i=0;i<150;i++) {
        await new Promise(resolve=>requestAnimationFrame(resolve));
        if(document.fullscreenElement!==main || main.querySelectorAll('video').length!==3 || video.currentTime<=start+0.1) continue;
        const gl = main.querySelector('canvas').getContext('webgl2'), pixel = new Uint8Array(4);
        gl.readPixels(gl.drawingBufferWidth>>1,gl.drawingBufferHeight>>1,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
        if(Math.max(...pixel.slice(0,3))>20) return Array.from(pixel);
      }
    })()`);
    assert(pixels, 'Fullscreen 3D display has no advancing non-black video');
    assert(await evaluate(`['开灯', '观众席正面'].every(label =>
      [...document.fullscreenElement.querySelectorAll('button')].some(button => button.textContent.trim() === label))`));
    await evaluate('document.exitFullscreen()');
    assert(await evaluate('!document.fullscreenElement'));
    console.log('PASS fullscreen subtree, advancing direct video and theater RGBA', pixels);
  } finally {
    socket.close();
  }
};

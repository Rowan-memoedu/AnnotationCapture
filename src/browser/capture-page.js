// A transparent window in the modal shows the actual tab. No permission,
// screenshot, clone or transfer of page pixels is needed to see it.
export function pagePreview({viewport, surface, ink, layer, frame, snapshot}) {
    const view = {width: innerWidth, height: innerHeight};
    const box = frame.getBoundingClientRect();
    const scale = Math.min(box.width / ink.naturalWidth, box.height / ink.naturalHeight);
    const width = ink.naturalWidth * scale, height = ink.naturalHeight * scale;
    const area = snapshot.overlay ? {
        x: box.left + snapshot.geometry.left, y: box.top + snapshot.geometry.top,
        width: snapshot.geometry.width, height: snapshot.geometry.height,
    } : {x: box.left + (box.width - width) / 2, y: box.top + (box.height - height) / 2, width, height};
    const pct = n => n * 100 + "%";
    const hidden = layer.animate({opacity: [0, 0]}, {duration: 1, fill: "both"});
    let effect;
    // Keep the document in place, including the current scroll position. The
    // modal sits in the browser's top layer, outside the document transform.
    function restore() {
        effect?.cancel();
        effect = undefined;
    }
    function resize() {
        restore();
        if (!surface.hasAttribute("data-page")) return;
        const ratio = Math.min(viewport.clientWidth / view.width, viewport.clientHeight / view.height);
        surface.style.width = view.width * ratio + "px";
        surface.style.height = view.height * ratio + "px";
        if (surface.dataset.page !== "live") return;
        const {left, top} = surface.getBoundingClientRect();
        const x = left + (1 - ratio) * scrollX, y = top + (1 - ratio) * scrollY;
        const transform = "translate(" + x + "px," + y + "px) scale(" + ratio + ")";
        const key = {transformOrigin:"0 0", transform};
        effect = document.documentElement.animate([key, key], {duration:1, fill:"both"});
    }
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    function show(visible, background) {
        restore();
        surface.querySelector(".inkPage")?.remove();
        if (!visible) {
            delete surface.dataset.page;
            surface.style.width = surface.style.height = "";
            ink.style.cssText = "";
            return;
        }
        if (background) {
            background.className = "inkPage";
            background.alt = "";
            background.draggable = false;
            surface.prepend(background);
        }
        surface.dataset.page = background ? "included" : "live";
        Object.assign(ink.style, {
            left:pct(area.x / view.width), top:pct(area.y / view.height),
            width:pct(area.width / view.width), height:pct(area.height / view.height),
        });
        resize();
    }
    return {
        show,
        dispose() {
            observer.disconnect();
            restore();
            hidden.cancel();
        },
        draw(ctx, screen, x, y) {
            const sx = screen.naturalWidth / view.width, sy = screen.naturalHeight / view.height;
            ctx.drawImage(screen, -x, -y);
            ctx.drawImage(ink, area.x * sx - x, area.y * sy - y, area.width * sx, area.height * sy);
        },
    };
}

// Only the explicit inclusion action can reach this fallback. Reject other
// tabs, windows and screens and release the stream before selecting a region.
let capturing = false;
export async function captureTab(signal, local) {
  const devices = navigator.mediaDevices;
  if (!devices?.getDisplayMedia || !devices.setCaptureHandleConfig || window !== top)
    throw Error(local('请使用支持当前标签页共享的桌面浏览器。','Use a browser with current-tab sharing.'));
  if (capturing) throw Error(local('请先完成上次截图。','Finish the previous capture first.'));
  capturing = true;
  const nonce = crypto.randomUUID();
  const video = document.createElement('video');
  const canvas = document.createElement('canvas');
  const stop = () => {
    video.srcObject?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  };
  signal.addEventListener('abort', stop, {once:true});
  try {
    devices.setCaptureHandleConfig({handle:nonce, permittedOrigins:[location.origin]});
    try {
      video.muted = true;
      video.srcObject = await devices.getDisplayMedia({audio:false,video:{displaySurface:'browser'},
        preferCurrentTab:true, selfBrowserSurface:'include', monitorTypeSurfaces:'exclude', surfaceSwitching:'exclude'});
      signal.throwIfAborted();
      const [track] = video.srcObject.getVideoTracks();
      const valid = () => track?.getSettings().displaySurface === 'browser' && track.getCaptureHandle?.()?.handle === nonce;
      const wrongTab = local('请只共享当前标签页。','Share this tab only.');
      if (!valid()) throw Error(wrongTab);
      await video.play();
      signal.throwIfAborted();
      if (!valid()) throw Error(wrongTab);
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      canvas.getContext('2d').drawImage(video, 0, 0);
    } finally {
      stop();
      devices.setCaptureHandleConfig({});
    }
    signal.throwIfAborted();
    return await new Promise((resolve,reject) => canvas.toBlob(blob => blob ? resolve(blob) :
      reject(Error(local('无法读取选区。','Could not capture this region.')))));
  } finally {
    signal.removeEventListener('abort', stop);
    capturing = false;
  }
}

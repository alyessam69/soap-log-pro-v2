/* Shift Hourly Report - Android bridge.
   Inside the Android app, the native layer exposes window.ShrBridge.
   This file implements the File System Access surface the app already uses
   (window.showOpenFilePicker -> handle.getFile / handle.createWritable) on
   top of Android's Storage Access Framework, so workbooks are read and
   written in place exactly like Chrome on the computer, and the app code
   itself does not change. Outside the app (no ShrBridge) this file does
   nothing and the app keeps its normal browser behavior.

   test5-diag: persistent on-screen diagnostic log. Every stage of a
   save/share writes one timestamped line into a small panel (tap DIAG to
   open/close). Lines never contain file bytes, base64, or form data. */
(function(){
  if(window.__shrBridgeLoaded) return;   /* loaded twice (page + native layer): run once */
  /* ---- diagnostics panel (created even if ShrBridge is missing) ---- */
  var diagLines=[], diagEl=null, diagList=null, diagBar=null, diagOpen=false;
  function appendDiagLine(line, isErr){
    if(!diagList) return;
    var d=document.createElement('div');
    d.textContent=line;
    if(isErr) d.style.color='#ff6666';
    diagList.appendChild(d);
    diagList.scrollTop=diagList.scrollHeight;
  }
  function setDiagOpen(open){
    diagOpen=open;
    if(diagList) diagList.style.display=open?'block':'none';
    if(diagBar) diagBar.textContent=open?'DIAG v5 ▾ (tap to hide)':'DIAG v5 ▸';
  }
  function ensureDiagDom(){
    if(diagEl||!document.body) return;
    diagEl=document.createElement('div');
    diagEl.style.cssText='position:fixed;left:6px;bottom:6px;z-index:2147483000;font:10px/1.45 monospace;color:#7fff9a;';
    diagBar=document.createElement('div');
    diagBar.textContent='DIAG v5 ▸';
    diagBar.style.cssText='display:inline-block;background:#111;border:1px solid #7fff9a;padding:2px 6px;border-radius:4px;';
    diagBar.addEventListener('click',function(){ setDiagOpen(!diagOpen); });
    diagList=document.createElement('div');
    diagList.style.cssText='display:none;background:rgba(0,0,0,.93);border:1px solid #7fff9a;border-radius:4px;margin-top:3px;padding:4px 6px;max-height:42vh;overflow-y:auto;max-width:94vw;white-space:pre-wrap;word-break:break-word;-webkit-user-select:text;user-select:text;color:#7fff9a;';
    diagEl.appendChild(diagBar);
    diagEl.appendChild(diagList);
    document.body.appendChild(diagEl);
    for(var i=0;i<diagLines.length;i++) appendDiagLine(diagLines[i].line, diagLines[i].isErr);
    if(diagOpen&&diagList) diagList.style.display='block';
  }
  function dlog(msg){
    try{
      var t=new Date();
      var stamp=('0'+t.getHours()).slice(-2)+':'+('0'+t.getMinutes()).slice(-2)+':'+('0'+t.getSeconds()).slice(-2);
      var isErr=/^(ERR|FAIL)/.test(msg);
      var line=stamp+'  '+msg;
      diagLines.push({line:line,isErr:isErr});
      ensureDiagDom();
      appendDiagLine(line,isErr);
      /* DIAG stays closed until he taps it */
    }catch(e){}
  }
  window.__shrDiag=dlog;
  window.__shrBridgeLoaded=true;
  if(document.readyState==='loading'){
    document.addEventListener('DOMContentLoaded',function(){ ensureDiagDom(); });
  }

  dlog('bridge diag v5 loaded');
  dlog('WebView UA: '+navigator.userAgent);

  if(!window.ShrBridge){
    dlog('ERR native interface ShrBridge is MISSING - running as plain browser');
    return;
  }
  dlog('native interface ShrBridge: present');

  var nextCb=1, cbs={};
  window.__shrResolve=function(id,ok,json){
    var c=cbs[id]; delete cbs[id]; if(!c) return;
    if(ok){
      try{ c.res(json?JSON.parse(json):null) }catch(e){ c.rej(e) }
    } else {
      var err;
      if(json==='AbortError'){
        err=new Error('The user aborted a request.');
        err.name='AbortError';
      } else {
        err=new Error(json||'Operation failed');
        err.name='Error';
      }
      c.rej(err);
    }
  };
  function op(name,args){
    return new Promise(function(res,rej){
      var id=nextCb++; cbs[id]={res:res,rej:rej};
      try{ window.ShrBridge.op(id, JSON.stringify({op:name, args:args||{}})); }
      catch(e){ delete cbs[id]; rej(e); }
    });
  }
  function b64ToBytes(b64){
    var bin=atob(b64), n=bin.length, u8=new Uint8Array(n);
    for(var i=0;i<n;i++) u8[i]=bin.charCodeAt(i);
    return u8;
  }
  function bytesToB64(u8){
    var CH=32768, parts=[];
    for(var i=0;i<u8.length;i+=CH){ parts.push(String.fromCharCode.apply(null, u8.subarray(i, i+CH))); }
    return btoa(parts.join(''));
  }
  function withTimeout(p,ms,label){
    return new Promise(function(res,rej){
      var t=setTimeout(function(){ rej(new Error(label+' timed out after '+Math.round(ms/1000)+'s')); },ms);
      p.then(function(v){ clearTimeout(t); res(v); },function(e){ clearTimeout(t); rej(e); });
    });
  }
  /* FileReader works on every WebView that can run the app at all; Blob.arrayBuffer
     (WebView 76+) and fetch(blob:) do not. Keep every byte path on this. */
  function blobToB64(blob){
    return new Promise(function(res,rej){
      try{
        var fr=new FileReader();
        fr.onload=function(){
          var s=String(fr.result||''), i=s.indexOf(',');
          res(i>=0?s.slice(i+1):s);
        };
        fr.onerror=function(){ rej(fr.error||new Error('read failed')); };
        fr.readAsDataURL(blob);
      }catch(e){ rej(e); }
    });
  }
  /* Keep the actual Blob behind every object URL so saving never needs to
     fetch a blob: URL back (unreliable in older WebViews). */
  var blobByUrl={};
  if(window.URL&&URL.createObjectURL){
    var origCreate=URL.createObjectURL.bind(URL);
    var origRevoke=URL.revokeObjectURL?URL.revokeObjectURL.bind(URL):null;
    URL.createObjectURL=function(b){
      var u=origCreate(b);
      try{ blobByUrl[u]=b; }catch(e){}
      return u;
    };
    if(origRevoke) URL.revokeObjectURL=function(u){
      try{ delete blobByUrl[u]; }catch(e){}
      return origRevoke(u);
    };
  }
  function showErr(msg){
    dlog('ERR '+msg);
    try{ op('toast',{text:String(msg)}).catch(function(){}); }catch(e){}
  }

  /* Save confirmations: the app asks __shrSaveWait(fileName) and the badge is
     only set after the native side reports the real write result. */
  var saveWaiters={};
  window.__shrSaveWait=function(name){
    return withTimeout(new Promise(function(res,rej){ saveWaiters[name]={res:res,rej:rej}; }),
      120000, 'waiting for the native save result');
  };
  function settleSave(name, ok, err){
    var w=saveWaiters[name];
    if(!w){ dlog('note: save result for "'+name+'" had no waiting badge'); return; }
    delete saveWaiters[name];
    if(ok){ w.res(true); return; }
    var e=(err instanceof Error)?err:new Error((err&&err.message)?err.message:String(err));
    if(err==='AbortError') e.name='AbortError';
    w.rej(e);
  }

  /* Web Share API: absent in Android WebView. Route through the native share sheet
     so the app's Share buttons behave like they do in Chrome. */
  if(!navigator.share){
    navigator.canShare=function(data){
      return !!(data&&((data.files&&data.files.length)||data.text||data.title||data.url));
    };
    navigator.share=function(data){
      data=data||{};
      var files=data.files?Array.prototype.slice.call(data.files):[];
      if(!files.length){
        dlog('tap: share text/title');
        return op('shareText',{title:data.title||'',text:data.text||'',url:data.url||''})
          .then(function(){ dlog('native: share sheet opened (text)'); });
      }
      var names=files.map(function(f){ return f.name||'?'; }).join(', ');
      dlog('tap: share '+files.length+' file(s): '+names);
      return withTimeout(Promise.all(files.map(function(f){return blobToB64(f)})),15000,'reading file(s) for share')
        .then(function(b64s){
          dlog('share: file bytes read ok');
          var payload=files.map(function(f,i){
            return {name:f.name||('file-'+i),type:f.type||'application/octet-stream',b64:b64s[i]};
          });
          return op('shareFiles',{title:data.title||'',files:payload});
        }).then(function(){
          dlog('native: share sheet opened');
        }).catch(function(e){
          if(e&&e.name==='AbortError'){ dlog('share cancelled'); }
          else { showErr('Share failed: '+(e&&e.message?e.message:e)); }
          throw e;
        });
    };
  }
  /* Clipboard writes are unreliable or absent in WebView. Route natively.
     navigator.clipboard is a READ-ONLY accessor on Navigator.prototype, so a
     plain assignment silently fails in a real engine - define an own property. */
  var clipIf={
    writeText:function(t){return op('copyText',{text:String(t)})},
    readText:function(){return Promise.reject(new Error('clipboard read is not supported in the app'))}
  };
  try{ Object.defineProperty(navigator,'clipboard',{configurable:true,writable:true,value:clipIf}); }catch(e){}
  /* a[download] clicks on blob: URLs: WebView's DownloadListener never sees the
     intended filename, so every export arrived under one guessed name. Intercept
     the click instead: we have the real name and the blob's real type. The
     native DownloadListener stays as a fallback for anything this misses. */
  var origAnchorClick=HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click=function(){
    try{
      var self=this, h=this.href, dn=this.download;
      if(dn&&h&&String(h).indexOf('blob:')===0){
        dlog('tap: save "'+dn+'"');
        var saved=blobByUrl[h];
        dlog(saved?'blob: captured when its URL was created':'blob: NOT captured, trying fetch(blob:) fallback');
        (saved?Promise.resolve(saved):fetch(h).then(function(r){return r.blob()}))
          .then(function(b){
            return withTimeout(blobToB64(b),8000,'blob read').then(function(b64){
              dlog('blob read ok ('+b64.length+' base64 chars, type '+(b.type||'?')+')');
              dlog('native: handing "'+dn+'" to the save picker…');
              return op('saveDownload',{name:dn,b64:b64,mime:b.type||''}).then(function(){
                dlog('native: save confirmed: "'+dn+'" written');
                settleSave(dn,true);
              },function(e){
                if(e&&e.name==='AbortError'){ dlog('save picker cancelled by user: "'+dn+'"'); }
                else { dlog('ERR native save "'+dn+'": '+(e&&e.message?e.message:e)); }
                settleSave(dn,false,e);
              });
            });
          })
          .catch(function(e){
            dlog('ERR save "'+dn+'": '+(e&&e.message?e.message:e));
            settleSave(dn,false,e);
          });
        return;
      }
    }catch(e){ dlog('ERR download interceptor: '+e); }
    return origAnchorClick.call(this);
  };
  function shrMakeHandle(hid, name){
    function getFile(){
      return op('read',{id:hid}).then(function(f){
        var bytes=b64ToBytes(f.b64);
        return {
          name:f.name||name,
          lastModified:Date.now(),
          arrayBuffer:function(){
            return Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset+bytes.byteLength));
          }
        };
      });
    }
    function createWritable(){
      var parts=[], pending=Promise.resolve();
      return Promise.resolve({
        write:function(data){
          if(data&&typeof data==='object'&&data.type==='write') data=data.data;
          if(data instanceof Blob){
            pending=pending.then(function(){ return data.arrayBuffer().then(function(ab){ parts.push(new Uint8Array(ab)); }); });
          } else if(data instanceof ArrayBuffer){
            parts.push(new Uint8Array(data));
          } else if(ArrayBuffer.isView(data)){
            parts.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
          } else if(typeof data==='string'){
            parts.push(new TextEncoder().encode(data));
          }
          return pending;
        },
        close:function(){
          return pending.then(function(){
            var total=0, i, o=0;
            for(i=0;i<parts.length;i++) total+=parts[i].length;
            var out=new Uint8Array(total);
            for(i=0;i<parts.length;i++){ out.set(parts[i],o); o+=parts[i].length; }
            return op('write',{id:hid, b64:bytesToB64(out)});
          });
        },
        truncate:function(){ parts=[]; return Promise.resolve(); }
      });
    }
    return {
      kind:'file',
      id:hid,
      name:name,
      getFile:getFile,
      createWritable:createWritable,
      isSameEntry:function(other){ return Promise.resolve(!!other&&other.name===name); }
    };
  }
  window.showOpenFilePicker=function(/* opts */){
    return op('open',{}).then(function(meta){ return [shrMakeHandle(meta.id, meta.name)]; });
  };
  /* the page may be rebuilt while Android shows its picker: the file itself is
     still open in the app, so the page can ask for the same handle back by the
     id it remembered instead of sending him to choose the workbook again */
  window.__shrHandleById=function(id,name){ return shrMakeHandle(id,name); };

  /* ---- share-sheet intake: photos shared into the app ----
     The photos are held in a queue until the bag page can actually take them.
     Rules this section follows (learned the hard way on 2026-12-24, when a share
     was logged and thrown away after nine seconds):
       - nothing is dropped on a timer. A slow page is a wait, not a loss;
       - the queue is written to sessionStorage, so a page reload resumes it
         instead of losing the photos (the native handles stay valid while the
         app's activity lives);
       - one photo at a time: read it, hand it over, wait until the page has it,
         then the next. That keeps a big batch from filling memory at once;
       - the page's own signal ("shr-bag-ready" / window.__bagReady) is used when
         it comes, and polling is only the fallback;
       - what is waiting and what is done is shown on screen, and if a photo
         cannot be delivered it says so on screen with a Retry button instead of
         writing one line into DIAG and forgetting it. */
  var shareQueue = [], shareDone = 0, shareTotal = 0, shareBusy = false,
      shareStalled = false, shareErrors = {}, shareWaitTimer = null,
      shareWaitFrom = 0, shareBanner = null, shareHideTimer = null,
      shareText = null, shareButtons = null, shareBtnFor;

  function shareStore() {
    try {
      if (shareQueue.length) sessionStorage.setItem('shr.share.queue', JSON.stringify(shareQueue));
      else sessionStorage.removeItem('shr.share.queue');
    } catch (e) { }
  }
  function shareRestore() {
    try {
      var j = JSON.parse(sessionStorage.getItem('shr.share.queue') || '[]');
      if (j && j.length) {
        for (var i = 0; i < j.length; i++) if (j[i] && j[i].id) shareQueue.push(j[i]);
        shareTotal = shareDone + shareQueue.length;
        dlog('share intake: ' + shareQueue.length + ' photo(s) still waiting from before');
      }
    } catch (e) { }
  }

  function shareBannerEl() {
    if (shareBanner && shareBanner.parentNode) return shareBanner;
    var host = document.body || document.documentElement;
    if (!host) return null;
    shareBanner = document.createElement('div');
    shareBanner.id = 'shrShareBanner';
    shareBanner.style.cssText = 'position:fixed;top:8px;left:50%;transform:translateX(-50%);' +
      'z-index:2147483001;background:rgba(17,17,17,.95);color:#7fff9a;border:1px solid #7fff9a;' +
      'border-radius:6px;font:12px/1.45 monospace;padding:6px 10px;max-width:92vw;text-align:center;display:none;';
    shareText = document.createElement('div');
    shareText.id = 'shrShareText';
    shareButtons = document.createElement('div');
    shareButtons.id = 'shrShareBtns';
    shareBanner.appendChild(shareText);
    shareBanner.appendChild(shareButtons);
    host.appendChild(shareBanner);
    return shareBanner;
  }
  /* The banner is built once and only its text changes, so a button on it stays
     under the finger instead of being rebuilt on every update. */
  function shareShow(text, opts) {
    opts = opts || {};
    var el = shareBannerEl();
    if (!el) return;
    if (shareText.textContent !== text) shareText.textContent = text;
    var want = opts.retry || null;
    if (shareBtnFor !== want) {
      shareBtnFor = want;
      shareButtons.innerHTML = '';
      if (want) {
        var b = document.createElement('button');
        b.textContent = (typeof want === 'function' && want.label) ? want.label : (opts.label || 'Retry');
        b.style.cssText = 'display:inline-block;margin:6px 4px 0;background:#7fff9a;color:#111;border:0;' +
          'border-radius:4px;padding:4px 14px;font:12px monospace;';
        b.addEventListener('click', function () {
          shareStalled = false; shareErrors = {}; shareWaitFrom = 0;
          shareBtnFor = undefined;
          shareButtons.innerHTML = '';
          shareShow('Trying again…');
          if (typeof want === 'function') want();
          else sharePump();
        });
        shareButtons.appendChild(b);
      }
    }
    el.style.display = 'block';
    clearTimeout(shareHideTimer);
    if (opts.hideAfter) shareHideTimer = setTimeout(function () { el.style.display = 'none'; }, opts.hideAfter);
  }
  function shareHide() {
    clearTimeout(shareHideTimer);
    if (shareBanner) shareBanner.style.display = 'none';
  }
  function shareWaiting() { return shareQueue.length; }

  function shareReady() {
    return !!(window.__bag && typeof window.__bag.addFiles === 'function');
  }

  /* add a batch of {id,name} from the native layer to the queue */
  function shareEnqueue(list) {
    var added = 0, i, it;
    for (i = 0; i < list.length; i++) {
      it = list[i];
      if (!it || !it.id) continue;
      if (shareQueue.some(function (q) { return q.id === it.id; })) continue;
      shareQueue.push({ id: it.id, name: it.name || ('photo ' + (shareQueue.length + 1)) });
      added++;
    }
    if (!added) return;
    shareTotal = shareDone + shareQueue.length;
    shareStore();
    dlog('share intake: ' + added + ' new photo(s), ' + shareQueue.length + ' waiting');
    /* put him on the Bag & Excel page straight away, before any photo is read or
       decoded, so a share lands where the photo will appear */
    try {
      var tab = document.querySelector('a.tab[data-pg="set"]');
      if (tab) tab.click();
    } catch (e) { }
    shareShow(shareQueue.length + ' photo(s) received — opening Bag & Excel…');
    sharePump();
  }

  function sharePump() {
    clearTimeout(shareWaitTimer); shareWaitTimer = null;
    if (shareBusy || shareStalled) return;
    if (!shareQueue.length) {
      if (shareTotal) {
        shareShow('Photos added: ' + shareDone + ' of ' + shareTotal, { hideAfter: 4000 });
        dlog('share intake: done, ' + shareDone + ' photo(s) in the bag page');
      }
      return;
    }
    if (!shareReady()) {
      /* The bag page has not published its hook yet. Ask it to start (open its tab,
         call its init if it exposes one) and keep waiting. No cap: the photos stay
         in the queue until the page takes them. */
      if (!shareWaitFrom) shareWaitFrom = Date.now();
      try {
        var tab = document.querySelector('a.tab[data-pg="set"]');
        var sec = document.getElementById('set');
        var bagOpen = !!(sec && sec.className && /(^|\s)on(\s|$)/.test(sec.className));
        if (tab && !bagOpen) { tab.click(); }
      } catch (e) { }
      try { if (typeof window.__bagInit === 'function') window.__bagInit(); } catch (e) { }
      var secs = Math.round((Date.now() - shareWaitFrom) / 1000);
      if (secs >= 45) {
        /* it is not coming up on its own: keep the photos, say so, and offer the
           one thing that actually recovers a stuck page */
        var reload = function () { location.reload(); };
        reload.label = 'Reload the page';
        shareShow(shareQueue.length + ' photo(s) still waiting: the bag page has not come up after ' +
          secs + 's. The photos are kept — reloading brings the page back.', { retry: reload });
      } else {
        shareShow(shareQueue.length + ' photo(s) waiting for the bag page… ' + secs + 's');
      }
      shareWaitTimer = setTimeout(sharePump, 250);
      return;
    }
    shareWaitFrom = 0;
    shareBusy = true;
    var it = shareQueue[0], idx = shareDone + 1;
    var tRead = Date.now(), tHand = 0;
    shareShow('Adding photo ' + idx + ' of ' + shareTotal + '…');
    dlog('share intake: reading photo ' + idx + ' of ' + shareTotal + ' ("' + it.name + '")');
    withTimeout(op('read', { id: it.id }), 120000, 'read shared photo').then(function (f) {
      tHand = Date.now();
      dlog('share intake: photo ' + idx + ' read from the phone in ' + (tHand - tRead) + ' ms');
      var bytes = b64ToBytes(f.b64);
      var name = f.name || it.name || ('photo ' + idx);
      var type = /\.png$/i.test(name) ? 'image/png' : (/\.webp$/i.test(name) ? 'image/webp' : 'image/jpeg');
      var file = new File([bytes], name, { type: type });
      /* the page decodes one photo at a time and returns a promise; waiting on it is
         what keeps a big batch from piling up in memory */
      return Promise.resolve(window.__bag.addFiles([file])).then(function () {
        shareQueue.shift();
        shareDone++;
        shareStore();
        dlog('share intake: photo ' + idx + ' of ' + shareTotal + ' is in the bag page (decode ' +
          (Date.now() - tHand) + ' ms, total ' + (Date.now() - tRead) + ' ms)');
      });
    }).catch(function (e) {
      var msg = (e && e.message) ? e.message : String(e);
      shareErrors[it.id] = (shareErrors[it.id] || 0) + 1;
      dlog('ERR share intake photo ' + idx + ' ("' + it.name + '"): ' + msg);
      if (shareErrors[it.id] >= 3) {
        /* keep it in the queue (it is not lost) but stop hammering: say so on screen */
        shareStalled = true;
        var again = function () { sharePump(); };
        again.label = 'Retry';
        shareShow('Could not add "' + it.name + '" to the bag page: ' + msg +
          ' — it is still waiting, tap Retry', { retry: again });
      }
    }).then(function () {
      shareBusy = false;
      if (!shareStalled) setTimeout(sharePump, 120);
    });
  }

  function shrIngest() {
    if (!window.ShrBridge || typeof window.ShrBridge.takeShare !== 'function') return;
    var json;
    try { json = window.ShrBridge.takeShare(); } catch (e) { return; }
    if (!json || json === '' || json === '[]') return;
    var list;
    try { list = JSON.parse(json); } catch (e) { return; }
    if (!list || !list.length) return;
    shareEnqueue(list);
  }

  window.__shrSharedArrived = function () { shrIngest(); };
  /* the page says it can take photos now */
  try {
    document.addEventListener('shr-bag-ready', function () {
      dlog('share intake: page reports the bag page is ready');
      sharePump();
    });
  } catch (e) { }
  window.__shrPageReady = function () { sharePump(); };
  /* what the intake is doing, for the DIAG panel and for tests */
  window.__shrShareState = function () {
    return { waiting: shareQueue.length, done: shareDone, total: shareTotal, busy: shareBusy, stalled: shareStalled };
  };

  shareRestore();
  setTimeout(shrIngest, 700);
  setTimeout(sharePump, 1200);
  window.addEventListener('load', function () { setTimeout(shrIngest, 300); sharePump(); });
})();

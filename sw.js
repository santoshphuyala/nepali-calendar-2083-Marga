/* Simple offline app-shell cache for Nepali Calendar. Version it when index.html changes. */
const CACHE='npcal-v9';
const FILES=['./','./index.html','./xlsx.full.min.js','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(FILES).catch(()=>{})).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(url.origin!==self.location.origin)return;
  /* HTML/navigations: network-first so app updates always reach installed apps;
     fall back to the cached shell when offline. Static assets stay cache-first. */
  const isHtml=req.mode==='navigate'||/\.html?$/.test(url.pathname)||url.pathname==='/'||url.pathname.endsWith('/');
  if(isHtml){
    e.respondWith(fetch(req).then(r=>{
      if(r.ok){const cl=r.clone();caches.open(CACHE).then(c=>c.put('./index.html',cl)).catch(()=>{})}
      return r;
    }).catch(()=>caches.match('./index.html')));
  }else{
    e.respondWith(caches.match(req).then(hit=>hit||fetch(req).then(r=>{if(r.ok)caches.open(CACHE).then(c=>c.put(req,r.clone()));return r})));
  }
});

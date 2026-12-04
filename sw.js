/* Cache only application files; no caching of imagery, weather or user data. */
const CACHE='pbgps-app-v9.9.1';
const LEAFLET='https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
const FILES=['./index.html','./styles.css','./data.js','./pdf-v95.js','./report-map-v991.js','./campaign-v97.js','./reliability-v99.js','./app.js','./manifest.json','./app-frame.png','./splash.png'];
self.addEventListener('install',event=>event.waitUntil((async()=>{const cache=await caches.open(CACHE);await cache.addAll(FILES.map(url=>new Request(url,{cache:'reload'})));await cache.add(new Request(LEAFLET,{mode:'cors',integrity:'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',cache:'reload'}));})()));
// No forced activation while an existing version is still open.
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const name of await caches.keys())if(name.startsWith('pbgps-app-')&&name!==CACHE)await caches.delete(name);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{const r=event.request,u=new URL(r.url);if(r.method!=='GET')return;const scope=new URL(self.registration.scope);const inside=u.origin===scope.origin&&u.pathname.startsWith(scope.pathname);const file=inside&&FILES.some(f=>new URL(f,scope).pathname===u.pathname);if(r.url===LEAFLET||file||inside&&r.mode==='navigate')event.respondWith((async()=>{const c=await caches.open(CACHE);if(inside&&r.mode==='navigate')return (await c.match(new URL('./index.html',scope).href))||fetch(r);return (await c.match(r,{ignoreSearch:true}))||fetch(r);})());});

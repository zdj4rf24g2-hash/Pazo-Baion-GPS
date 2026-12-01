/* PAZO BAION GPS v9.9.0: funciones puras y diario activo independiente. */
(() => {
  'use strict';
  const clone = x => JSON.parse(JSON.stringify(x));
  const validXY = (lat,lng) => typeof lat==='number' && typeof lng==='number' && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat)<=90 && Math.abs(lng)<=180;
  const explicitId = f => {const id=f?.id ?? f?.properties?.id ?? f?.properties?.ID ?? f?.properties?._pbgpsId; return id==null || String(id).trim()==='' ? null : String(id);};
  function splitRoute(points){
    const out=[]; let current=null, previous;
    for(const p of points||[]){const key=p.routePart??'legacy'; if(!current||key!==previous){current=[];out.push(current);previous=key;} current.push(p);}
    return out;
  }
  function open(){return new Promise((ok,fail)=>{const r=indexedDB.open('pazo_baion_active_v99',1);r.onupgradeneeded=()=>{r.result.createObjectStore('meta',{keyPath:'id'});const s=r.result.createObjectStore('points',{keyPath:['id','kind','index']});s.createIndex('work','id');};r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);r.onblocked=()=>fail(new Error('Diario ocupado'));});}
  async function tx(mode,fn){const db=await open();return new Promise((ok,fail)=>{const t=db.transaction(['meta','points'],mode);let result;t.oncomplete=()=>{db.close();ok(result);};t.onabort=t.onerror=()=>{db.close();fail(t.error||new Error('Diario no guardado'));};try{fn(t.objectStore('meta'),t.objectStore('points'),v=>result=v);}catch(e){t.abort();fail(e);}});}
  const kinds=['pointsOriginal','pointsClean'];
  function put(work){const w=clone(work);return tx('readwrite',(m,p)=>{const r=m.get(w.id);r.onsuccess=()=>{const old=r.result;const counts={};for(const kind of kinds){const arr=w[kind]||[];const start=old?.counts?.[kind]||0;for(let i=Math.max(0,start-1);i<arr.length;i++)p.put({id:w.id,kind,index:i,point:arr[i]});for(let i=arr.length;i<start;i++)p.delete([w.id,kind,i]);counts[kind]=arr.length;delete w[kind];}m.put({id:w.id,counts,work:w});};});}
  function getAll(){return tx('readonly',(m,p,set)=>{const a=m.getAll(),b=p.getAll();let ready=0;const done=()=>{if(++ready!==2)return;const by=new Map(a.result.map(x=>[x.id,{...x.work,pointsOriginal:[],pointsClean:[]}]));for(const x of b.result){const w=by.get(x.id);if(w&&kinds.includes(x.kind))w[x.kind][x.index]=x.point;}set([...by.values()]);};a.onsuccess=b.onsuccess=done;});}
  function remove(id){return tx('readwrite',(m,p)=>{m.delete(id);const r=p.index('work').openKeyCursor(IDBKeyRange.only(id));r.onsuccess=()=>{const c=r.result;if(c){p.delete(c.primaryKey);c.continue();}};});}
  window.PBGPS99={validXY,explicitId,splitRoute,active:{put,getAll,remove}};
})();

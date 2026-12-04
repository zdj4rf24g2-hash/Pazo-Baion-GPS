/* Cartografía documental provisional. PNOA/IGN, sin almacenamiento persistente. */
(() => {
  'use strict';
  const R=6378137, source='PNOA cedido por © Instituto Geográfico Nacional de España';
  const point=p=>{const x=Number(p?.[0]),y=Number(p?.[1]);return p?.[0]!=null&&p?.[1]!=null&&Number.isFinite(x)&&Number.isFinite(y)&&Math.abs(x)<=180&&Math.abs(y)<85?[R*x*Math.PI/180,R*Math.log(Math.tan(Math.PI/4+y*Math.PI/360))]:null;};
  const line=arr=>Array.isArray(arr)?arr.map(point).filter(Boolean):[];
  function model(w){
    const fs=[...(w.parcelFeatures||[]),w.parcelFeature].filter(Boolean);
    const rings=fs.flatMap(f=>{const g=f.geometry;return (g?.type==='Polygon'?[g.coordinates]:g?.type==='MultiPolygon'?g.coordinates:[]).flatMap(poly=>poly.map(line));}).filter(a=>a.length>=3);
    const segments=(w.pruningSegments||[]).map(s=>line(s.geometry?.coordinates)).filter(a=>a.length>=2);
    const zones=(w.pruningZones||[]).flatMap(s=>(s.geometry?.coordinates||[]).map(line)).filter(a=>a.length>=3);
    const routes=(w.routeSections||[w.pointsClean||[]]).map(s=>line(s.map(p=>[p.lng,p.lat]))).filter(a=>a.length>=2);
    const pts=rings.length?rings.flat():[...segments.flat(),...routes.flat(),...zones.flat()];
    if(pts.length<2)return null;
    let x0=Infinity,y0=Infinity,x1=-Infinity,y1=-Infinity;
    for(const [x,y] of pts){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
    const cx=(x0+x1)/2,cy=(y0+y1)/2,dx=Math.max(15,x1-x0)*1.16,dy=Math.max(15,y1-y0)*1.16;
    const aspect=Math.max(.65,Math.min(1.6,dx/dy));
    const width=1000,height=Math.round(width/aspect),scale=Math.max(dx/width,dy/height);
    const bounds=[cx-width*scale/2,cy-height*scale/2,cx+width*scale/2,cy+height*scale/2];
    return {rings,segments,zones,routes,width,height,bounds};
  }
  function urlFor(m){return 'https://www.ign.es/wms-inspire/pnoa-ma?'+new URLSearchParams({SERVICE:'WMS',VERSION:'1.3.0',REQUEST:'GetMap',LAYERS:'OI.OrthoimageCoverage',STYLES:'',CRS:'EPSG:3857',BBOX:m.bounds.join(','),WIDTH:m.width,HEIGHT:m.height,FORMAT:'image/jpeg'});}
  async function create(w){
    const m=model(w);if(!m)return null;
    let timer;try{
      const img=await new Promise((resolve,reject)=>{const i=new Image();i.crossOrigin='anonymous';i.onload=()=>resolve(i);i.onerror=reject;timer=setTimeout(()=>reject(new Error('Tiempo de espera PNOA')),8000);i.src=urlFor(m);});
      if(img.naturalWidth!==m.width||img.naturalHeight!==m.height)return null;
      const c=document.createElement('canvas');c.width=m.width;c.height=m.height;const g=c.getContext('2d');g.drawImage(img,0,0);
      // Una respuesta uniforme (sin imagen útil) no se presenta como ortofoto.
      const pixels=g.getImageData(0,0,m.width,m.height).data;let min=255,max=0;for(let i=0;i<pixels.length;i+=160){const v=(pixels[i]+pixels[i+1]+pixels[i+2])/3;min=Math.min(min,v);max=Math.max(max,v);}if(max-min<8)return null;
      const [x0,y0,x1,y1]=m.bounds;
      function stroke(arr,color,width,closed=false){if(arr.length<2)return;g.beginPath();arr.forEach(([x,y],i)=>{const a=(x-x0)/(x1-x0)*m.width,b=(y1-y)/(y1-y0)*m.height;i?g.lineTo(a,b):g.moveTo(a,b);});if(closed)g.closePath();g.lineJoin='round';g.lineCap='round';g.strokeStyle='#17291f';g.lineWidth=width+3;g.stroke();g.strokeStyle=color;g.lineWidth=width;g.stroke();}
      m.rings.forEach(a=>stroke(a,'#fff0af',6,true));m.zones.forEach(a=>stroke(a,'#e1a34b',4,true));m.segments.forEach(a=>stroke(a,'#ffb52e',5));m.routes.forEach(a=>stroke(a,'#5de4ff',5));
      return {data:c.toDataURL('image/jpeg',.88),width:m.width,height:m.height,source};
    }catch(e){return null;}finally{clearTimeout(timer);}
  }
  window.PBGPSReportMap={model,urlFor,create,source};
})();

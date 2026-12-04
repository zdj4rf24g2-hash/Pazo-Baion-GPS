(() => {
  "use strict";

  const VERSION = "Beta v9.9.1 provisional";
  const LS = {
    map: "pbgps_parcel_geojson_v08",
    incidentLayer: "pbgps_incident_layer_geojson_v08",
    lists: "pbgps_lists_v08",
    terminalOperator: "pbgps_terminal_operator",
    day: "pbgps_day_config_v08",
    history: "pbgps_history_v08",
    historyRecord: "pbgps_history_work:",
    incidents: "pbgps_incidents_v08",
    active: "pbgps_active_work_v08",
    activeRecord: "pbgps_active_work:",
    currentLayers: "pbgps_current_layers_v987",
    layerSetId: "pbgps_selected_layer_set_v95"
  };

  const WIND_INTERVAL_MS = 30 * 60 * 1000;
  const WIND_FETCH_TIMEOUT_MS = 8000;
  const PRUNING_AUTOSAVE_MS = 15 * 1000;
  const WIND_SOURCE_NAME = "Open-Meteo Forecast API";
  const WIND_SOURCE_DETAIL = "Viento a 10 m · modelo meteorológico interpolado · consulta automática online";

  const state = {
    parcelsGeoJSON: null,
    incidentsGeoJSON: null,
    selectedFeature: null,
    selectedParcels: [],
    historyScope: null,
    repeatWorkType: "",
    pruningEditor: null,
    pruningLocation: null,
    savingPruning: false,
    finishingWorks: new Map(),
    windRequests: new WeakSet(),
    importingArchive: false,
    selectedParcelName: "",
    workType: "",
    dayConfig: null,
    terminalOperatorDialog: null,
    maps: {},
    layers: {},
    watchId: null,
    currentPos: null,
    gpsCalibration: null,
    work: null,
    reportMapReady: false,
    trackingFollow: true,
    reportWork: null,
    reportOrigin: "work",
    reportHistoryIndex: null,
    reportParentGroup: null,
    tickerStarted: false,
    historyFilter: "all",
    historyCampaign: "all",
    historyWorkType: "all",
    historyCache: null,
    archiveWriteQueue: Promise.resolve(),
    archiveReady: Promise.resolve(),
    treatmentDraft: null,
    historyReturnTo: "screen-map-load",
    pendingResumeAfterDay: null,
    liveSpeedKmh: null,
    activeLayerSetId: null,
    layersDirty: false,
    navigationRevision: 0,
    lastStorageWarningAt: 0,
    lastHeartbeatAt: Date.now(),
    activeCache: new Map(), activeQueue: Promise.resolve(), activeReady:false, storageFailed:false, wakeLock:null, wakePending:false
  };

  const $ = (id) => document.getElementById(id);
  const qsa = (sel) => Array.from(document.querySelectorAll(sel));

  const storage = {
    get(key, fallback=null){
      try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    },
    set(key, value){
      try{ localStorage.setItem(key, JSON.stringify(value)); return true; }
      catch(err){ console.warn("No se pudo guardar en almacenamiento local", key, err); return false; }
    },
    remove(key){ localStorage.removeItem(key); },
    records(prefix){
      try {
        return Object.keys(localStorage).filter(key=>key.startsWith(prefix)).map(key=>this.get(key));
      } catch { return []; }
    }
  };

  function isRecord(value){
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function isWorkRecord(work){
    if(!isRecord(work) || typeof work.id !== "string" || !work.id.trim() || work.id.length >= 250 || work.isTreatmentGroup) return false;
    const collections = ["segments","events","stopLog","pointsOriginal","pointsClean","incidents","windReadings","pruningSegments","pruningZones"];
    return collections.every(key=>work[key] == null || (Array.isArray(work[key]) && work[key].every(isRecord))) &&
      ["day","activeDay","gpsStats","gpsCalibration","finalSnapshot","parcelFeature","pruningClosure"].every(key=>work[key] == null || isRecord(work[key])) &&
      (work.parcelFeatures == null || (Array.isArray(work.parcelFeatures) && work.parcelFeatures.every(isRecord))) &&
      (work.routeSections == null || (Array.isArray(work.routeSections) && work.routeSections.every(section=>Array.isArray(section) && section.every(isRecord)))) &&
      (!work.segments || work.segments.every(segment=>segment.jornada == null || isRecord(segment.jornada))) &&
      (work.parcel == null || typeof work.parcel === "string") && (work.type == null || typeof work.type === "string");
  }

  function legacyHistory(){
    const entries = storage.get(LS.history,[]);
    return Array.isArray(entries) ? entries : [];
  }

  function getActiveRecords(){
    return [...mergeWorkSnapshots([storage.get(LS.active)],storage.records(LS.activeRecord),[...state.activeCache.values()]).values()];
  }

  function getActiveRecord(id){
    const legacy = storage.get(LS.active);
    return mergeWorkSnapshots([legacy?.id === id ? legacy : null],[storage.get(LS.activeRecord+id)],[state.activeCache.get(id)]).get(id) || null;
  }

  function removeActiveRecord(work){
    const cached=state.activeCache.get(work.id);
    if(cached && work.savedAt && compareWorkSnapshots(cached,work)>0)return;
    state.activeCache.delete(work.id);
    state.activeQueue=state.activeQueue.catch(()=>{}).then(()=>PBGPS99.active.remove(work.id)).catch(err=>storageWarning(err));
    for(const key of [LS.activeRecord+work.id,LS.active]){
      const saved = storage.get(key);
      if(saved?.id === work.id && (work.savedAt == null || compareWorkSnapshots(saved,work) <= 0)) storage.remove(key);
    }
  }

  // Cada ficha se escribe bajo su propia clave. El historial antiguo se sigue leyendo.
  function getHistoryEntries(){
    return [...mergeWorkSnapshots(legacyHistory(),state.historyCache || [],storage.records(LS.historyRecord)).values()];
  }

  function workRevisionTime(work){
    return toMs(work.savedAt) || lastKnownWorkAt(work) || toMs(work.createdAt) || 0;
  }

  function compareWorkSnapshots(work,previous){
    if(!isWorkRecord(previous)) return 1;
    return Number(workIsCompleted(work))-Number(workIsCompleted(previous)) ||
      workRevisionTime(work)-workRevisionTime(previous) ||
      Number(!work.compactedForStorage)-Number(!previous.compactedForStorage) ||
      (lastKnownWorkAt(work) || 0)-(lastKnownWorkAt(previous) || 0);
  }

  function mergeWorkSnapshots(...sources){
    const merged = new Map();
    for(const source of sources){
      for(const work of source){
        if(!isWorkRecord(work)) continue;
        const previous = merged.get(work.id);
        if(!previous || compareWorkSnapshots(work,previous) >= 0) merged.set(work.id,work);
      }
    }
    return merged;
  }

  function queueArchiveWrite(work){
    const archive=window.PAZO_BAION_ARCHIVE;
    if(!archive || !work?.id) return Promise.resolve(false);
    const snap=clonePlain(work);
    const task=state.archiveWriteQueue.catch(()=>{}).then(async()=>{
      const saved = await archive.putWork(snap,compareWorkSnapshots);
      if(isWorkRecord(saved)) state.historyCache = historyWithSnapshot(saved);
    });
    state.archiveWriteQueue=task.catch(err=>{
      storageWarning(err);
      console.error('Error al archivar trabajo completo',err);
      if(Date.now()-state.lastStorageWarningAt>60000){
        state.lastStorageWarningAt=Date.now();
        toast('No se pudo guardar la copia IndexedDB. Conserva el historial local y exporta una copia completa JSON antes de cerrar.');
      }
    });
    return task.then(()=>true,()=>false);
  }
  async function initWorkArchive(){
    const archive=window.PAZO_BAION_ARCHIVE;
    if(!archive) return;
    try{
      const fromDb=await archive.getWorks();
      const merged=mergeWorkSnapshots(fromDb,getHistoryEntries());
      state.historyCache=Array.from(merged.values()).sort((a,b)=>
        (toMs(b.startedAt)||toMs(b.savedAt)||0)-(toMs(a.startedAt)||toMs(a.savedAt)||0));
      const dbById = new Map(fromDb.filter(isWorkRecord).map(work=>[work.id,work]));
      if(fromDb.some(work=>!isWorkRecord(work)) || legacyHistory().some(work=>!isWorkRecord(work)) ||
          [...storage.records(LS.historyRecord),...storage.records(LS.activeRecord)].some(work=>!isWorkRecord(work))){
        toast("Hay fichas con un formato inválido. Se han conservado en el almacenamiento y el historial muestra las fichas que se pueden leer.");
      }
      for(const w of state.historyCache){
        const prev=dbById.get(w.id);
        if(prev!==w && (!prev || JSON.stringify(prev)!==JSON.stringify(w))) await queueArchiveWrite(w);
      }
      if(document.querySelector('#screen-history.active'))renderHistory();
      if(document.querySelector('#screen-work-type.active'))renderWorkTypeSelection();
      if(document.querySelector('#screen-pruning-day-report.active')) refreshPruningDayOperators();
    }catch(err){
      console.warn('Archivo IndexedDB no disponible; se conserva historial anterior',err);
      state.historyCache=getHistoryEntries();
    }
  }
  function campaignOfWork(w){
    const ms=toMs(w?.startedAt)||toMs(w?.createdAt)||toMs(w?.finishedAt);
    return Number(w?.campaign)|| (ms ? new Date(ms).getFullYear() : null);
  }
  function treatmentKey(w){
    return w?.treatmentId && Number(w.treatmentNumber)>0 && Number(w.campaign)>0
      ? `${w.campaign}-${w.treatmentId}` : null;
  }
  function activeTreatmentGroups(campaign){
    const groups=new Map();
    const active = getActiveRecords().filter(work=>!workIsCompleted(work));
    if(state.work && !workIsCompleted(state.work)) active.push(state.work);
    for(const w of mergeWorkSnapshots(getHistoryEntries(),active).values()){
      if(!isPhytosanitaryWorkType(w.type) || !treatmentKey(w))continue;
      if(campaign && Number(w.campaign)!==Number(campaign))continue;
      const key=treatmentKey(w);
      if(!groups.has(key))groups.set(key,{id:w.treatmentId,campaign:Number(w.campaign),number:Number(w.treatmentNumber),works:[]});
      groups.get(key).works.push(w);
    }
    return [...groups.values()].sort((a,b)=>b.campaign-a.campaign||b.number-a.number);
  }
  function populateTreatmentSetup(){
    const campaign=Number($('treatmentCampaign').value);
    const select=$('existingTreatmentSelect');
    const groups=activeTreatmentGroups(campaign);
    select.replaceChildren();
    groups.forEach(g=>{
      const o=document.createElement('option');
      o.value=g.id;
      o.textContent=`Tratamiento ${g.number} · campaña ${g.campaign} (${new Set(g.works.map(w=>w.parcel)).size} parcelas)`;
      select.append(o);
    });
    if(!groups.length){const o=document.createElement('option');o.value='';o.textContent='Sin tratamientos de esta campaña';select.append(o);}
    const existing=document.querySelector('input[name="treatmentMode"]:checked')?.value==='existing';
    $('existingTreatmentArea').classList.toggle('hidden',!existing);
    $('confirmTreatmentSetup').disabled=existing&&!groups.length;
    $('treatmentSetupInfo').textContent=existing
      ? 'El nuevo recorrido se guardará como una ficha separada del mismo tratamiento.'
      : 'Se reservará el siguiente número libre de esta campaña al preparar el trabajo. No se reutilizarán números eliminados.';
  }
  function openTreatmentSetup(){
    $('treatmentCampaign').value=String(new Date().getFullYear());
    document.querySelector('input[name="treatmentMode"][value="new"]').checked=true;
    populateTreatmentSetup();
    show('screen-treatment-setup');
  }
  function confirmTreatmentSetup(){
    const campaign=Number($('treatmentCampaign').value);
    if(!Number.isInteger(campaign)||campaign<2020||campaign>2100)return toast('Indica una campaña válida (2020–2100).');
    const mode=document.querySelector('input[name="treatmentMode"]:checked')?.value||'new';
    if(mode==='existing'){
      const group=activeTreatmentGroups(campaign).find(g=>g.id===$('existingTreatmentSelect').value);
      if(!group)return toast('Selecciona un tratamiento registrado.');
      state.treatmentDraft={mode,campaign,treatmentId:group.id,treatmentNumber:group.number};
    }else state.treatmentDraft={mode:'new',campaign};
    show('screen-gps-calibration');
  }
  async function allocateTreatment(){
    const draft=state.treatmentDraft||{mode:'new',campaign:new Date().getFullYear()};
    if(draft.mode==='existing')return {...draft};
    const campaign=Number(draft.campaign);
    const knownMax=Math.max(0,...activeTreatmentGroups(campaign).map(g=>g.number));
    const archive=window.PAZO_BAION_ARCHIVE;
    if(!archive)throw new Error('Almacenamiento seguro no disponible para numerar tratamientos');
    const number=await archive.nextNumber(campaign,knownMax);
    if(!Number.isSafeInteger(number)||number<1)throw new Error('No fue posible reservar el número');
    return {campaign,treatmentNumber:number,treatmentId:`tratamiento-${campaign}-${number}`};
  }
  function treatmentCaption(w){
    return w?.treatmentNumber && w?.campaign ? `Tratamiento ${w.treatmentNumber} · campaña ${w.campaign}` : '';
  }
  function workGeometries(w,{currentFallback=true}={}){
    const features=(Array.isArray(w.parcelFeatures)?w.parcelFeatures:[]).filter(Boolean);
    if(w.parcelFeature && !features.some(f=>JSON.stringify(f.geometry)===JSON.stringify(w.parcelFeature.geometry)))features.push(w.parcelFeature);
    if(currentFallback && !features.length && w.reportOrigin!=='history'){
      const byName=resolveWorkParcel(w);
      if(byName)features.push(byName);
    }
    return features.filter(f=>f?.geometry && ['Polygon','MultiPolygon'].includes(f.geometry.type));
  }
  function routeSections(w){
    if(w.isTreatmentGroup && Array.isArray(w.routeSections))return w.routeSections.map(s=>cleanRoutePoints(s));
    return PBGPS99.splitRoute(recoverRouteForReport(w));
  }
  function buildTreatmentReport(group){
    const works=group.works.map(w=>normalizeWorkForReport(w,'history'));
    const times=works.map(w=>toMs(w.startedAt)||toMs(w.createdAt)).filter(Boolean);
    const finishes=works.map(w=>toMs(w.finishedAt)).filter(Boolean);
    const completed=works.every(workIsCompleted);
    const parcels=[...new Set(works.map(w=>w.parcel||'Sin nombre'))];
    const all=works.flatMap(w=>routeSections(w));
    const gpsStats=works.reduce((acc,w)=>{
      const g=w.gpsStats||{};
      ['count','sum','bad','doubtful','discarded'].forEach(k=>acc[k]=(acc[k]||0)+(Number(g[k])||0));
      acc.worst=Math.max(acc.worst||0,Number(g.worst)||0);return acc;
    },{});
    return {
      id:group.id, treatmentId:group.id,campaign:group.campaign,treatmentNumber:group.number,
      isTreatmentGroup:true,partWorks:works,
      parcel:parcels.join(' · '),parcelFeatures:works.flatMap(workGeometries),
      type:'Aplicación de fitosanitarios', status:completed?'finalizado':'pendiente',
      startedAt:times.length?Math.min(...times):null,finishedAt:completed&&finishes.length?Math.max(...finishes):null,
      pointsOriginal:works.flatMap(w=>w.pointsOriginal||[]),pointsClean:all.flat(),routeSections:all,
      events:works.flatMap(w=>w.events||[]),incidents:works.flatMap(w=>w.incidents||[]),
      windReadings:works.flatMap(w=>w.windReadings||[]),gpsStats,
      day:works[0]?.day||{},distanceM:works.reduce((sum,w)=>sum+(Number(w.distanceM)||0),0),
      refills:works.reduce((sum,w)=>sum+(Number(w.refills)||0),0),
      stops:works.reduce((sum,w)=>sum+(Number(w.stops)||0),0),
      _combinedTime:{activeMs:works.reduce((v,w)=>v+reportEffectiveActiveMs(w),0),
        stoppedMs:works.reduce((v,w)=>v+reportStoppedMs(w),0),
        elapsedMs:works.reduce((v,w)=>v+reportTotalMs(w),0)},
      reportOrigin:'history'
    };
  }
  // Recuperación conservadora: solo una coincidencia inequívoca en las capas guardadas.
  // No modifica ni sustituye la geometría histórica persistida.
  async function fillMissingReportGeometry(w){
    if(!w)return w;
    const list=w.isTreatmentGroup?(w.partWorks||[]):[w];
    if(list.every(part=>workGeometries(part,{currentFallback:false}).length))return w;
    let sets=[];
    try{sets=await layerDb.getAll();}catch(err){console.warn('No se pudieron consultar las capas guardadas',err);}
    for(const part of list){
      if(workGeometries(part,{currentFallback:false}).length || !part.parcel)continue;
      const sources=[{id:state.activeLayerSetId,name:'capas actualmente cargadas',parcelsGeoJSON:state.parcelsGeoJSON},...sets];
      const unique=new Map();
      for(const set of sources){
        if(part.parcelLayerSetId != null && String(set.id) !== String(part.parcelLayerSetId)) continue;
        for(const f of matchingWorkParcels(part,set.parcelsGeoJSON)){
          unique.set(JSON.stringify(f.geometry),{f,source:set.name || 'conjunto guardado'});
        }
      }
      if(unique.size===1){
        const found=[...unique.values()][0];
        part.parcelFeature=clonePlain(found.f);
        part.reportRecoveredGeometrySource=found.source;
      }else if(unique.size>1){part.reportGeometryAmbiguous=true;}
    }
    if(w.isTreatmentGroup){
      w.parcelFeatures=list.flatMap(part=>workGeometries(part));
      w.reportRecoveredGeometrySource=list.some(part=>part.reportRecoveredGeometrySource) ? 'conjuntos locales' : null;
      w.reportGeometryAmbiguous=list.some(part=>part.reportGeometryAmbiguous);
    }
    return w;
  }

  function reportGeoWarning(w){
    let notices=[];
    if(!workGeometries(w).length) notices.push('No está disponible el perímetro de la parcela en esta ficha. No se inventan límites.');
    if(w.reportGeometryAmbiguous)notices.push('Existen varias parcelas con el mismo nombre en conjuntos guardados. No se ha elegido ninguna geometría sin confirmación.');
    if(w.reportRecoveredGeometrySource)notices.push('Contorno tomado de las capas locales guardadas ('+w.reportRecoveredGeometrySource+'). Puede no coincidir con los límites históricos de la fecha del trabajo; no se han modificado los datos originales.');
    const pts=routeSections(w).flat();
    const accuracy=(Number(w.gpsStats?.sum)||0)/(Number(w.gpsStats?.count)||1);
    if(accuracy>20)notices.push(`Precisión GPS media insuficiente: aproximadamente ±${Math.round(accuracy)} m. El dibujo es orientativo.`);
    const active=reportEffectiveActiveMs(w);
    const speed=active>0?(Number(w.distanceM)||0)/(active/3600000)/1000:null;
    if(speed!==null && speed>35)notices.push(`Distancia y tiempo incompatibles con un recorrido habitual de tractor (${speed.toFixed(1).replace('.',',')} km/h de media). Conservar y revisar datos originales.`);
    if(pts.length<2 && !isPruningWork(w))notices.push('No hay suficientes puntos GPS válidos para representar un recorrido completo.');
    let jumps=0;
    for(const section of routeSections(w)){
      for(let i=1;i<section.length;i++){
        const a=section[i-1],b=section[i],t1=toMs(a.time),t2=toMs(b.time);
        if(!isValidRoutePoint(a)||!isValidRoutePoint(b)||!t1||!t2||t2<=t1)continue;
        const kmh=haversine(a,b)/((t2-t1)/3600000)/1000;
        if(kmh>35)jumps++;
      }
    }
    if(jumps)notices.push(`${jumps} tramo(s) GPS muestran velocidad instantánea superior a 35 km/h; revisar saltos de posición antes de interpretar la distancia.`);
    return notices;
  }
  function exportIncidentsGeoJSON(){
    const recorded=storage.get(LS.incidents,[]);
    const features=recorded.filter(isValidRoutePoint).map(inc=>({
      type:'Feature',id:inc.id,
      geometry:{type:'Point',coordinates:[Number(inc.lng),Number(inc.lat)]},
      properties:{id:inc.id,nombre:inc.type||'Incidencia',tipo:inc.type||'Incidencia',
        estado:inc.status||'',parcela:inc.parcel||'',observaciones:inc.notes||'',fecha:inc.at||'',
        fuente:'PAZO BAION GPS',precision_m:inc.accuracy??null}
    }));
    const data={type:'FeatureCollection',name:'Incidencias registradas PAZO BAION GPS',
      properties:{version:VERSION,exportedAt:new Date().toISOString(),
        note:'El GeoJSON no incluye fotos. Para conservarlas, exportar la copia JSON completa.'},features};
    downloadBlob('PAZO_BAION_INCIDENCIAS_'+todayIso()+'.geojson',JSON.stringify(data,null,2),'application/geo+json');
    if(recorded.length!==features.length)toast(`${recorded.length-features.length} incidencia(s) sin coordenadas no pueden exportarse como puntos. Conserva el JSON completo.`);
  }
  async function exportArchiveBundle(){
    try{
      const archive=window.PAZO_BAION_ARCHIVE;
      await state.archiveReady;
      await state.archiveWriteQueue;
      await state.activeQueue.catch(()=>{});
      const sources = await Promise.allSettled([
        archive?.getWorks(), archive?.getCounters(), layerDb.getAll()
      ]);
      const labels = ['archivo de fichas','contadores de tratamiento','conjuntos de capas guardados'];
      const unavailable = labels.filter((_,i)=>!Array.isArray(sources[i].value));
      const [fromDb,counters,layerSets] = sources.map(source=>source.value || []);
      const merged = mergeWorkSnapshots(fromDb,getHistoryEntries(),getActiveRecords());
      // Una ficha finalizada que solo se está visualizando puede haberse borrado del historial.
      if(state.work && (!workIsCompleted(state.work) || merged.has(state.work.id) || state.finishingWorks.has(state.work.id))){
        const live = snapshotForArchive(state.work);
        const freshest = mergeWorkSnapshots([merged.get(live.id)],[live]);
        merged.set(live.id,freshest.get(live.id));
      }
      const works = [...merged.values()].map(work=>work.pendingFinishAt || work.status === 'trabajando' ? snapshotForArchive(work) : work);
      const payload={format:'PAZO_BAION_GPS_ARCHIVO_V97',version:VERSION,exportedAt:new Date().toISOString(),
        warning:'Copia local sin envío a servidores. Conservar en lugar seguro. Puede incluir coordenadas, notas y fotografías de incidencias.',
        ...(unavailable.length ? {unavailable} : {}),
        works,counters,layerSets,
        currentParcelsGeoJSON:state.parcelsGeoJSON,
        currentIncidentsGeoJSON:state.parcelsGeoJSON ? state.incidentsGeoJSON : null,
        terminalOperator:getTerminalOperator(),
        dayConfig:storage.get(LS.day,null),
        savedLists:storage.get(LS.lists,null),
        localIncidents:storage.get(LS.incidents,[]),
        activeLayerSetId:state.activeLayerSetId||null};
      downloadBlob(`PAZO_BAION_COPIA_TRABAJOS_${todayIso()}.json`,JSON.stringify(payload,null,2),'application/json');
      if(!unavailable.length){storage.set("pbgps_last_backup",payload.exportedAt);$("lastBackup99").textContent="Última copia exportada: "+dateTimeLabelFromMs(toMs(payload.exportedAt));}
      if(unavailable.length) toast(`Se ha exportado una copia con los datos disponibles. No se pudo leer: ${unavailable.join(', ')}.`);
    }catch(err){toast('No se pudo exportar la copia de seguridad: '+err.message);}
  }

  function snapshotForArchive(work){
    const snapshot = clonePlain(work);
    completeRecordedFinish(snapshot);
    if(snapshot.status !== 'trabajando') return snapshot;
    if(work === state.work && isPruningWork(work) && !document.hidden){
      snapshot.pruningCheckpointAt = state.pruningEditor?.finishAt ?? Date.now();
    }
    closeInterruptedWork(snapshot,lastKnownWorkAt(snapshot) || snapshot.createdAt || Date.now(),"Interrupción para copia de seguridad");
    return snapshot;
  }
  async function importArchiveBundle(file){
    if(!file || state.importingArchive) return;
    state.importingArchive = true;
    try{
      const obj=JSON.parse(await file.text());
      const works=Array.isArray(obj?.works)?obj.works:(obj?.work?[obj.work]:null);
      if(!works) throw new Error('La copia JSON no contiene fichas.');
      const validImportedWork=w=>isWorkRecord(w)&&(!w.status||['preparado','trabajando','parado','pendiente','finalizado'].includes(w.status))&&['pointsOriginal','pointsClean'].every(k=>(w[k]||[]).every(isValidRoutePoint))&&(!w.parcelFeature||isValidParcelsGeoJSON({type:'FeatureCollection',features:[w.parcelFeature]}))&&(w.routeSections||[]).every(a=>a.every(isValidRoutePoint));
      const invalidIndex = works.findIndex(work=>!validImportedWork(work));
      const coordinateOrNull=x=>x?.lat==null&&x?.lng==null||isValidRoutePoint(x);
      if(works.some(w=>['events','incidents','windReadings'].some(k=>Array.isArray(w?.[k])&&w[k].some(x=>!coordinateOrNull(x)))))throw new Error('Coordenadas inválidas en eventos, incidencias o viento.');
      if(obj.localIncidents!=null&&(!Array.isArray(obj.localIncidents)||obj.localIncidents.some(x=>!isRecord(x)||typeof x.id!=='string'||!coordinateOrNull(x))))throw new Error('Incidencias locales inválidas.');
      if(new Set(works.map(w=>w?.id)).size!==works.length)throw new Error('Identificadores de trabajo duplicados.');
      if(obj.currentParcelsGeoJSON&&!isValidParcelsGeoJSON(obj.currentParcelsGeoJSON)||obj.currentIncidentsGeoJSON&&!isValidIncidentsGeoJSON(obj.currentIncidentsGeoJSON)||obj.layerSets&&(!Array.isArray(obj.layerSets)||obj.layerSets.some(x=>!isValidParcelsGeoJSON(x?.parcelsGeoJSON)||x.incidentsGeoJSON&&!isValidIncidentsGeoJSON(x.incidentsGeoJSON))))throw new Error('Capas de la copia inválidas.');
      if(invalidIndex >= 0) throw new Error(`La ficha ${invalidIndex+1} de la copia tiene un formato inválido. No se ha importado la copia.`);
      if(!confirm(`¿Importar hasta ${works.length} fichas sin borrar las existentes? Los conflictos más recientes se consultarán individualmente.`))return;
      await state.archiveReady;
      await state.archiveWriteQueue;
      const archive=window.PAZO_BAION_ARCHIVE;
      const warnings = [];
      const existing = mergeWorkSnapshots(getHistoryEntries());
      const activeIds = new Set([...state.finishingWorks.keys(),state.work?.id,...getActiveRecords().map(work=>work.id)]);
      const candidates = new Map();
      for(const work of works){
        if(!activeIds.has(work.id) && !existing.has(work.id) && !candidates.has(work.id)) candidates.set(work.id,work);
      }
      let replaced=0;
      for(const work of works){const old=existing.get(work.id);if(!old||activeIds.has(work.id)||compareWorkSnapshots(work,old)<=0)continue;
        if(confirm(`Ficha ${work.parcel||work.id}: local ${old.savedAt||'sin fecha'} / copia ${work.savedAt||'sin fecha'}. ¿Restaurar la ficha más reciente de la copia?`)){
          if(await archiveWorkSnapshot(work))replaced++;else warnings.push('No se pudo restaurar '+work.id);
        }
      }
      if(obj.terminalOperator&&!getTerminalOperator()&&typeof obj.terminalOperator==='string')storage.set(LS.terminalOperator,obj.terminalOperator);
      let added = 0;
      if(candidates.size){
        let imported;
        let archived = false;
        try{
          imported = await archive.addMissingWorks([...candidates.values()]);
          archived = true;
        }catch(err){
          console.warn('No se pudieron restaurar fichas en IndexedDB',err);
          const fromDb = archive ? await archive.getWorks().catch(()=>null) : [];
          if(fromDb){
            const dbById = new Map(fromDb.map(work=>[work.id,work]));
            imported = [...candidates.values()].map(work=>({work:dbById.get(work.id) || work, added:!dbById.has(work.id)}));
          }else warnings.push('No se pudo verificar el archivo de fichas. Conserva el JSON para volver a importarlas.');
        }
        if(imported){
          let missed = 0;
          for(const {work,added:inserted} of imported){
            if(!isWorkRecord(work) || (!writeLocalWork(work) && !archived)){
              missed++;
              continue;
            }
            state.historyCache = historyWithSnapshot(work);
            if(inserted) added++;
          }
          if(missed) warnings.push(`No se pudieron restaurar ${missed} fichas. Conserva el JSON original.`);
        }
      }
      if(Array.isArray(obj.counters) && obj.counters.length){
        try{
          for(const c of obj.counters){
            if(c && Number.isSafeInteger(Number(c.last)) && Number(c.last)>0 && Number.isInteger(Number(c.campaign))){
              await archive.ensureMinimumNumber(c.campaign,c.last);
            }
          }
        }catch(err){
          console.warn('No se pudieron restaurar los contadores de tratamiento',err);
          warnings.push('No se pudieron restaurar los contadores de tratamiento.');
        }
      }
      await restoreArchiveLayers(obj,warnings);
      renderTerminalOperator();
      if(obj.savedLists && typeof obj.savedLists === 'object'){
        const lists = storage.get(LS.lists,{...window.PAZO_BAION_DEFAULTS});
        for(const key of ['operators','tractors','sprayers','incidentTypes']){
          if(!Array.isArray(obj.savedLists[key])) continue;
          const valid = obj.savedLists[key].filter(item=>typeof item === 'string' && item.trim());
          lists[key] = [...new Set([...(lists[key] || []),...valid])];
        }
        if(storage.set(LS.lists,lists)) initLists();
        else warnings.push('No hubo espacio para restaurar las listas.');
      }
      if(!storage.get(LS.day,null)&&obj.dayConfig && typeof obj.dayConfig==='object'){
        if(!storage.set(LS.day,obj.dayConfig)) warnings.push('No hubo espacio para restaurar la configuración de jornada.');
      }
      if(Array.isArray(obj.localIncidents)){
        const local=storage.get(LS.incidents,[]);
        const ids=new Set(local.map(i=>i.id));
        const addedInc=obj.localIncidents.filter(i=>i?.id&&!ids.has(i.id));
        if(addedInc.length && !storage.set(LS.incidents,[...local,...addedInc]))
          warnings.push('No hubo espacio para restaurar las incidencias registradas.');
      }
      renderHistory();
      toast([`${added} fichas nuevas importadas; ${replaced} actualizadas.`,...warnings].join('\n'));
    }catch(err){toast('No se pudo completar la importación: '+err.message);}
    finally{state.importingArchive = false;}
  }

  function setAppHeight(){
    document.documentElement.style.setProperty("--app-height", `${window.innerHeight}px`);
  }

  function afterLayoutStable(fn){
    // iPhone/Safari necesita que la pantalla activa tenga tamaño real antes de crear Leaflet.
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(fn, 40)));
  }

  function show(screenId){
    state.navigationRevision++;
    stopPruningLocation();
    setAppHeight();
    qsa(".screen").forEach(s => s.classList.remove("active"));
    if(screenId !== "screen-work") $("workMapShell").classList.remove("work-map-expanded");
    if(screenId !== "screen-report" && $("reportMapShell")) $("reportMapShell").classList.remove("is-expanded");
    const screen = $(screenId);
    state.gpsCalibrationRequest = null;
    screen.classList.add("active");
    if(screenId === "screen-map-load") renderTerminalOperator();
    if($('lastBackup99'))$('lastBackup99').textContent='Última copia exportada: '+(storage.get('pbgps_last_backup')?dateTimeLabelFromMs(toMs(storage.get('pbgps_last_backup'))):'no consta');
    if(screenId === "screen-gps-calibration") resetGpsCalibrationUi();
    if(screenId === "screen-work-type") renderWorkTypeSelection();
    if(screenId === "screen-work"){
      const operator = state.work?.activeOperator || state.work?.day?.operator || "";
      $("workOperatorName").textContent = operator;
      $("workOperatorName").classList.toggle("hidden", !operator);
      updatePruningWorkControls();
    }
    afterLayoutStable(() => {
      if(screenId === "screen-parcel-select") setupAllMap();
      if(screenId === "screen-parcel-detail") setupParcelMap();
      if(screenId === "screen-work") setupWorkMap();
      if(screenId === "screen-report") renderReport();
      if(screenId === "screen-history") renderHistory();
      if(screenId === "screen-pruning-zones" && screen.classList.contains("active")) setupPruningMap();
    });
  }

  function toast(msg){ alert(msg); }

  function formatMeters(m){
    if(m === null || m === undefined || !isFinite(m)) return "—";
    return "±" + Math.round(m) + " m";
  }
  function gpsClass(acc){
    if(acc === null || acc === undefined || !isFinite(acc)) return {label:"Sin datos", cls:"muted"};
    if(acc <= 5) return {label:"Buena", cls:"good"};
    if(acc <= 10) return {label:"Aceptable", cls:"accept"};
    if(acc <= 20) return {label:"Límite", cls:"warn"};
    return {label:"Mala", cls:"bad"};
  }
  function fmtTime(ms){
    if(!isFinite(ms) || ms < 0) ms = 0;
    const total = Math.floor(ms/1000);
    const h = Math.floor(total/3600);
    const m = Math.floor((total%3600)/60);
    const s = total%60;
    if(h>0) return `${String(h).padStart(2,"0")}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
    return `${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
  }
  function haversine(a,b){
    if(!a || !b) return 0;
    const R=6371000, toRad=d=>d*Math.PI/180;
    const dLat=toRad(b.lat-a.lat), dLng=toRad(b.lng-a.lng);
    const lat1=toRad(a.lat), lat2=toRad(b.lat);
    const x=Math.sin(dLat/2)**2 + Math.cos(lat1)*Math.cos(lat2)*Math.sin(dLng/2)**2;
    return 2*R*Math.atan2(Math.sqrt(x), Math.sqrt(1-x));
  }

  function isFeatureCollection(gj){
    return gj && gj.type === "FeatureCollection" && Array.isArray(gj.features);
  }

  function isParcelFeature(feature){
    return feature?.type === "Feature" && ["Polygon","MultiPolygon"].includes(feature.geometry?.type);
  }

  function isParcelRing(ring){
    if(!Array.isArray(ring) || ring.length < 4 || !ring.every(isMapCoordinate)) return false;
    // Validate without redundant consecutive vertices; preserve the imported data.
    ring = ring.filter((point,index)=>index === 0 ||
      point[0] !== ring[index-1][0] || point[1] !== ring[index-1][1]);
    if(ring.length < 4) return false;
    const origin = ring[0];
    const last = ring.at(-1);
    if(origin[0] !== last[0] || origin[1] !== last[1]) return false;
    let area = 0;
    for(let i=1;i<ring.length-1;i++){
      area += crossMapPoints(origin,ring[i],ring[i+1]);
    }
    if(area === 0) return false;
    const count = ring.length-1;
    const edges = ring.slice(0,-1).map((a,index)=>{
      const b = ring[index+1];
      return {a,b,index,min:Math.min(a[0],b[0]),max:Math.max(a[0],b[0])};
    }).sort((a,b)=>a.min-b.min);
    for(let i=0;i<count;i++){
      const {a,b,index} = edges[i];
      if(a[0] === b[0] && a[1] === b[1]) return false;
      for(let j=i+1;j<count && edges[j].min <= edges[i].max;j++){
        const {a:c,b:d,index:other} = edges[j];
        const follows = other === (index+1)%count;
        if(follows || index === (other+1)%count){
          const [left,shared,right] = follows ? [a,b,d] : [c,d,b];
          if(crossMapPoints(left,shared,right) === 0 &&
              (left[0]-shared[0])*(right[0]-shared[0])+(left[1]-shared[1])*(right[1]-shared[1]) > 0) return false;
          continue;
        }
        if(parcelEdgesIntersect(a,b,c,d)) return false;
      }
    }
    return true;
  }

  function parcelEdgesIntersect(a,b,c,d){
    if([0,1].some(i=>Math.max(a[i],b[i]) < Math.min(c[i],d[i]) || Math.max(c[i],d[i]) < Math.min(a[i],b[i]))) return false;
    const side = (p,q,r)=>Math.sign(crossMapPoints(p,q,r));
    return side(a,b,c)*side(a,b,d) <= 0 && side(c,d,a)*side(c,d,b) <= 0;
  }

  function isValidParcelsGeoJSON(gj){
    if(!isFeatureCollection(gj)) return false;
    const parcels = gj.features.filter(isParcelFeature);
    const ids=parcels.map(PBGPS99.explicitId).filter(x=>x!==null);
    return new Set(ids).size===ids.length && parcels.length===gj.features.length && parcels.length > 0 && parcels.every(({geometry})=>{
      const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
      return Array.isArray(polygons) && polygons.length > 0 && polygons.every(rings=>
        Array.isArray(rings) && rings.length > 0 && rings.every(isParcelRing) && rings.slice(1).every((hole,i)=>hole.every(p=>pointInRing(p,polygonEdges(rings[0]))===1) && !polygonEdges(hole).some(([a,b])=>polygonEdges(rings[0]).some(([c,d])=>parcelEdgesIntersect(a,b,c,d))) && rings.slice(1,i+1).every(other=>pointInRing(hole[0],polygonEdges(other))===-1&&pointInRing(other[0],polygonEdges(hole))===-1&&!polygonEdges(hole).some(([a,b])=>polygonEdges(other).some(([c,d])=>parcelEdgesIntersect(a,b,c,d))))));
    });
  }

  function isValidIncidentsGeoJSON(gj){
    // La capa de incidencias puede estar vacía o contener puntos, líneas o polígonos.
    return isFeatureCollection(gj) && gj.features.every(f=>{
      if(f?.type!=="Feature")return false;
      const g=f?.geometry,c=g?.coordinates;if(!g)return false;
      if(g.type==='Point')return isMapCoordinate(c);
      if(g.type==='MultiPoint')return Array.isArray(c)&&c.length>0&&c.every(isMapCoordinate);
      const line=a=>Array.isArray(a)&&a.length>=2&&a.every(isMapCoordinate);
      if(g.type==='LineString')return line(c);
      if(g.type==='MultiLineString')return Array.isArray(c)&&c.length>0&&c.every(line);
      if(['Polygon','MultiPolygon'].includes(g.type))return isValidParcelsGeoJSON({type:'FeatureCollection',features:[f]});
      return false;
    });
  }

  // Compatibilidad interna con versiones anteriores del código.
  function isValidGeoJSON(gj){
    return isValidParcelsGeoJSON(gj);
  }

  function featureName(f){
    return f?.properties?.NAME || f?.properties?.name || f?.properties?.Nombre || f?.properties?.nombre || "Parcela sin nombre";
  }

  function getBoundsFromGeoJSON(gj){
    const coords=[];
    const walk = (c) => {
      if(typeof c?.[0] === "number" && isFinite(c[0]) && isFinite(c[1])) coords.push([c[1], c[0]]);
      else if(Array.isArray(c)) c.forEach(walk);
    };
    if(isParcelFeature(gj)) walk(gj.geometry.coordinates);
    else if(Array.isArray(gj?.features)) gj.features.filter(isParcelFeature).forEach(f => walk(f.geometry.coordinates));
    return coords.length ? L.latLngBounds(coords) : null;
  }


  // Beta v9.5: conjuntos de capas independientes en IndexedDB.
  // Mantiene las claves v08 para leer instalaciones anteriores, sin emparejar
  // accidentalmente incidencias de una finca con parcelas de otra.
  const EMPTY_INCIDENT_LAYER = () => ({type:"FeatureCollection", features:[]});
  const layerDb = {
    async open(){
      if(!window.indexedDB) throw new Error("Este navegador no permite guardar varios conjuntos de capas.");
      return new Promise((resolve, reject) => {
        const request = indexedDB.open("pazo_baion_local_v95", 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          if(!db.objectStoreNames.contains("layerSets")) db.createObjectStore("layerSets", {keyPath:"id"});
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error || new Error("No se pudo abrir el almacén local."));
        request.onblocked = () => reject(new Error("Almacenamiento ocupado por otra pestaña."));
      });
    },
    async transact(mode, method, value){
      const db = await this.open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("layerSets", mode);
        const store = tx.objectStore("layerSets");
        const req = method === "getAll" ? store.getAll() : method === "get" ? store.get(value) : method === "put" ? store.put(value) : store.delete(value);
        let result;
        req.onsuccess = () => { result = req.result; };
        req.onerror = () => { /* transaction rejection below */ };
        tx.oncomplete = () => { db.close(); resolve(result); };
        tx.onerror = () => { db.close(); reject(tx.error || req.error || new Error("No se pudo guardar el conjunto.")); };
        tx.onabort = () => { db.close(); reject(tx.error || new Error("Se canceló el guardado.")); };
      });
    },
    getAll(){return this.transact("readonly", "getAll");},
    get(id){return this.transact("readonly", "get", id);},
    put(value){return this.transact("readwrite", "put", value);},
    delete(id){return this.transact("readwrite", "delete", id);}
  };

  function setLayerStatusEmpty(){
    $("incidentLayerStatus").className = "status-card muted";
    $("incidentLayerStatus").textContent = "Incidencias: pendientes de seleccionar. Si no existen, se guardará una capa vacía.";
  }

  function setLayerSetInfo(){
    const label = $("layerSetName").value.trim();
    $("activeLayerSetInfo").textContent = state.layersDirty
      ? "Cambios sin guardar como conjunto" + (label ? ` · ${label}` : ". Escribe un nombre para conservarlos.")
      : state.activeLayerSetId ? `Conjunto guardado activo: ${label || "seleccionado"}` : "Capas actuales sin un conjunto guardado con nombre.";
  }

  function updateLayerButtons(){
    updateContinueAvailability();
    $("saveLayerSet").disabled = !isValidParcelsGeoJSON(state.parcelsGeoJSON);
    setLayerSetInfo();
    const count = (state.parcelsGeoJSON?.features || []).filter(isParcelFeature).length;
    const summary = $("activeMapSummary");
    summary.classList.toggle("ok", count > 0);
    summary.classList.toggle("muted", !count);
    summary.textContent = count
      ? `${state.activeLayerSetId ? ($("layerSetName").value.trim() || "Conjunto guardado") : "Capas cargadas"} · ${count} ${count === 1 ? "parcela" : "parcelas"}`
      : "Abre un conjunto guardado o importa el archivo de parcelas.";
    $("continueAfterMap").textContent = count ? "Continuar con este mapa" : "Continuar al mapa";
  }

  async function refreshLayerSets(){
    const sel = $("savedLayerSetSelect");
    try{
      const sets = (await layerDb.getAll()).sort((a,b) => String(a.name).localeCompare(String(b.name), "es"));
      const current = sel.value || state.activeLayerSetId;
      sel.innerHTML = "";
      if(!sets.length){
        const option = document.createElement("option");
        option.value = "";
        option.textContent = "Todavía no hay conjuntos guardados";
        sel.appendChild(option);
      }
      for(const set of sets){
        const option = document.createElement("option");
        option.value = set.id;
        option.textContent = `${set.name} · ${(set.parcelsGeoJSON?.features || []).length} parcelas`;
        sel.appendChild(option);
      }
      if(sets.some(item => item.id === current)) sel.value = current;
      $("savedSetCount").textContent = `(${sets.length})`;
      $("loadLayerSet").disabled = !sets.length;
      $("deleteLayerSet").disabled = !sets.length;
      return sets;
    }catch(err){
      sel.innerHTML = '<option value="">Almacenamiento de conjuntos no disponible</option>';
      $("savedSetCount").textContent = "";
      $("loadLayerSet").disabled = true;
      $("deleteLayerSet").disabled = true;
      console.warn("No se pudieron leer los conjuntos guardados", err);
      return [];
    }
  }

  function parcelAliases(f){return Array.isArray(f?.properties?._pbgpsAliases)?f.properties._pbgpsAliases:[];}
  function legacyParcelIdentity(f){return JSON.stringify(f?.geometry?.coordinates||[]).slice(0,180);}
  function identityHash(f){const str=JSON.stringify(f.geometry?.coordinates||[]);let h=2166136261;for(let i=0;i<str.length;i++)h=Math.imul(h^str.charCodeAt(i),16777619);return 'pbgps-'+(h>>>0).toString(16)+'-'+str.length;}
  function identifyParcels(gj,previous=null){
    const old=previous?.features||[];const features=gj.features.map(f=>{
      if(f.id!=null||f.properties?.id!=null||f.properties?.ID!=null)return f;
      const exact=old.filter(x=>JSON.stringify(x.geometry)===JSON.stringify(f.geometry));
      const named=old.filter(x=>String(featureName(x)).trim().toLowerCase()===String(featureName(f)).trim().toLowerCase());
      const sameNameCount=gj.features.filter(x=>String(featureName(x)).trim().toLowerCase()===String(featureName(f)).trim().toLowerCase()).length;
      const match=exact.length===1?exact[0]:named.length===1&&sameNameCount===1?named[0]:null;
      const candidate=match && !exact.length && named.length===1 && !confirm(`Parcela «${featureName(f)}» con nuevo perímetro. ¿Mantener su identificador e histórico?`)?null:match;
      const id=candidate?(PBGPS99.explicitId(candidate)||identityHash(candidate)):(f.properties?._pbgpsId||identityHash(f));
      const aliases=[...new Set([...(Array.isArray(f.properties?._pbgpsAliases)?f.properties._pbgpsAliases:[]),legacyParcelIdentity(f),...(candidate?[legacyParcelIdentity(candidate),...(Array.isArray(candidate.properties?._pbgpsAliases)?candidate.properties._pbgpsAliases:[])]:[])])];
      return {...f,properties:{...f.properties,_pbgpsId:id,_pbgpsAliases:aliases}};
    });return {...gj,features};
  }
  function setActiveLayers(gj, incidents, set=null, {restore=false,dirty=false}={}){
    if(!isValidParcelsGeoJSON(gj)) throw new Error("El conjunto no contiene parcelas válidas.");
    gj=identifyParcels(gj);
    if(!isValidParcelsGeoJSON(gj))throw new Error("Identificadores de parcela duplicados.");
    const pairedIncidents = isValidIncidentsGeoJSON(incidents) ? incidents : null;
    const selection = set ? {id:set.id} : {parcelsGeoJSON:gj,incidentsGeoJSON:pairedIncidents,dirty};
    if(!restore && !storage.set(LS.currentLayers,selection)){
      throw new Error("No se pudieron guardar las capas juntas. Sigue seleccionado el mapa anterior.");
    }
    state.parcelsGeoJSON = gj;
    state.incidentsGeoJSON = pairedIncidents;
    clearParcelSelection();
    state.activeLayerSetId = set?.id || null;
    state.layersDirty = dirty;
    $("layerSetName").value = set?.name || "";
    renderParcelPreview(state.parcelsGeoJSON);
    if(pairedIncidents) renderIncidentLayerStatus(pairedIncidents);
    else setLayerStatusEmpty();
    updateLayerButtons();
  }

  async function restoreArchiveLayers(backup,warnings){
    const sameLayer = (a,b) => JSON.stringify(a) === JSON.stringify(b);
    const current = state.parcelsGeoJSON;
    const backupMap = isValidParcelsGeoJSON(backup.currentParcelsGeoJSON) ? backup.currentParcelsGeoJSON : null;
    const backupIncidents = isValidIncidentsGeoJSON(backup.currentIncidentsGeoJSON) ? backup.currentIncidentsGeoJSON : null;
    const savedId = backup.activeLayerSetId;
    const localId = state.activeLayerSetId;
    let sourceSet;
    let restoredSet;
    let skipped = 0;

    if(Array.isArray(backup.layerSets)){
      for(const set of backup.layerSets){
        if(typeof set?.id !== 'string' || !set.id || !isValidParcelsGeoJSON(set.parcelsGeoJSON)){
          skipped++;
          continue;
        }
        if(set.id === savedId) sourceSet = set;
        try{
          let local = await layerDb.get(set.id);
          if(!local){
            await layerDb.put(set);
            local = set;
          }
          const compatible = sameLayer(local.parcelsGeoJSON,set.parcelsGeoJSON) &&
            sameLayer(local.incidentsGeoJSON ?? null,set.incidentsGeoJSON ?? null);
          if(compatible && set.id === savedId) restoredSet = local;
          if(!compatible) skipped++;
        }catch(err){
          console.warn('No se pudo restaurar un conjunto de capas',err);
          skipped++;
        }
      }
    }
    if(skipped) warnings.push(`${skipped} conjunto(s) de capas no se restauraron por conflicto, geometría inválida o fallo de almacenamiento.`);

    // Conservar el mapa actual si pertenece a otro conjunto o tiene cambios locales.
    const referenceMap = backupMap || sourceSet?.parcelsGeoJSON;
    const currentValid = isValidParcelsGeoJSON(current);
    const currentIncidents = state.incidentsGeoJSON;
    const pairFromBackup = restoredSet && (!backupMap || (sameLayer(restoredSet.parcelsGeoJSON,backupMap) &&
      (!backupIncidents || sameLayer(restoredSet.incidentsGeoJSON,backupIncidents))));
    const compatibleLocalIncidents = !currentIncidents || sameLayer(currentIncidents,restoredSet?.incidentsGeoJSON);
    const preserveCurrent = currentValid && (state.layersDirty || localId || !referenceMap ||
      !sameLayer(current,referenceMap) || !compatibleLocalIncidents);
    try{
      if(!preserveCurrent && pairFromBackup){
        setActiveLayers(restoredSet.parcelsGeoJSON,restoredSet.incidentsGeoJSON,restoredSet);
      }else if(!currentValid && (backupMap || sourceSet)){
        const parcels = backupMap || sourceSet.parcelsGeoJSON;
        const incidents = backupMap ? backupIncidents : sourceSet.incidentsGeoJSON;
        setActiveLayers(parcels,incidents);
      }
    }catch(err){warnings.push(err.message);}
    if(savedId && state.activeLayerSetId !== savedId){
      if(preserveCurrent && restoredSet) warnings.push('El mapa que ya estaba abierto se conserva. El conjunto de la copia está en los conjuntos guardados.');
      else if(!preserveCurrent) warnings.push('No se pudo recuperar la selección del conjunto que estaba activo en la copia.');
    }
    if(backup.currentParcelsGeoJSON && !backupMap){
      warnings.push('La capa de parcelas de la copia carece de geometría válida.');
    }
    await refreshLayerSets();
    if(state.activeLayerSetId) $("savedLayerSetSelect").value = state.activeLayerSetId;
    updateLayerButtons();
  }

  async function initSavedLayerSets(){
    const selection = storage.get(LS.currentLayers);
    const id = selection ? selection.id : storage.get(LS.layerSetId);
    try{
      // Se importa una única vez el último par de capas de v9.4, sin borrar el original.
      const legacy = storage.get(LS.map, null);
      if(isValidParcelsGeoJSON(legacy)){
        const old = await layerDb.get("legacy-v94");
        if(!old){
          const inc = storage.get(LS.incidentLayer, null);
          await layerDb.put({id:"legacy-v94", name:"Capas anteriores (v9.4)",
            parcelsGeoJSON:legacy, incidentsGeoJSON:isValidIncidentsGeoJSON(inc) ? inc : EMPTY_INCIDENT_LAYER(),
            savedAt:new Date().toISOString(), migrated:true});
        }
      }
    }catch(err){
      console.warn("No se pudo completar la migración de conjuntos", err);
    }
    if(id){
      try{
        const latest = await layerDb.get(id);
        if(!latest) throw new Error("No se encontró el conjunto seleccionado.");
        setActiveLayers(latest.parcelsGeoJSON,latest.incidentsGeoJSON,latest,{restore:true});
      }catch(err){
        console.warn("No se pudo cargar el conjunto seleccionado",err);
        toast("El conjunto seleccionado no está disponible. Abre otro conjunto de capas.");
      }
    }
    await refreshLayerSets();
    updateLayerButtons();
  }

  async function saveNamedLayerSet(){
    if(!isValidParcelsGeoJSON(state.parcelsGeoJSON)) return toast("Selecciona primero el archivo de parcelas.");
    const name = $("layerSetName").value.trim().replace(/\s+/g, " ");
    if(!name){ $("layerSetName").focus(); return toast("Escribe un nombre para distinguir este conjunto de parcelas."); }
    const all = await refreshLayerSets();
    const existing = all.find(x => x.name.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"));
    if(existing && existing.id !== state.activeLayerSetId && !confirm(`Ya existe el conjunto «${existing.name}». ¿Sustituir sus capas por las seleccionadas?`)) return;
    const id = existing?.id || (state.activeLayerSetId && !state.layersDirty ? state.activeLayerSetId : `set-${Date.now()}-${Math.random().toString(36).slice(2,9)}`);
    const identified=identifyParcels(state.parcelsGeoJSON,existing?.parcelsGeoJSON);
    if(!isValidParcelsGeoJSON(identified))return toast("Identificadores de parcela duplicados; no se ha guardado el conjunto.");
    const obj = {id, name, parcelsGeoJSON:identified,
      incidentsGeoJSON:isValidIncidentsGeoJSON(state.incidentsGeoJSON) ? state.incidentsGeoJSON : EMPTY_INCIDENT_LAYER(),
      savedAt:new Date().toISOString()};
    try{
      await layerDb.put(obj);
      setActiveLayers(obj.parcelsGeoJSON,obj.incidentsGeoJSON,obj);
      await refreshLayerSets();
      $("savedLayerSetSelect").value = id;
      updateLayerButtons();
      toast(`Conjunto «${name}» guardado con sus capas de parcelas e incidencias.`);
    }catch(err){
      toast("No se pudo guardar el conjunto: " + err.message + ". Conserva los GeoJSON originales.");
    }
  }

  function ensureNoUnsecuredWork(reason="cambiar de conjunto"){
    if(state.importingArchive){
      toast("Espera a que termine la restauración de la copia.");
      return false;
    }
    const w = state.work;
    if(!w || workIsCompleted(w)) return true;
    if(!confirm(`Hay un trabajo sin finalizar (${w.parcel || "parcela"}). Para ${reason} se guardará como pendiente. ¿Continuar?`)) return false;
    if(w.status === "trabajando"){
      closeInterruptedWork(w,state.finishingWorks.get(w.id) ?? Date.now(),"Cambio de parcela/conjunto");
    }
    if(!saveHistorySnapshotProtected({...w, status:"pendiente"}, "trabajo pendiente antes de cambiar de conjunto")) return false;
    if(!saveActiveSnapshot(w)){
      toast("No se pudo asegurar el trabajo activo. Cambio cancelado.");
      return false;
    }
    stopGpsWatch();
    state.work = null;
    updateWakeLock();
    return true;
  }

  async function loadNamedLayerSet(){
    const id = $("savedLayerSetSelect").value;
    if(!id) return toast("Elige un conjunto guardado.");
    if(state.layersDirty && !confirm("Hay capas nuevas sin guardar como conjunto. ¿Descartarlas y cargar el conjunto seleccionado?")) return;
    if(!ensureNoUnsecuredWork("cargar otras parcelas")) return;
    try{
      const set = await layerDb.get(id);
      if(!set) throw new Error("Ya no existe el conjunto elegido.");
      setActiveLayers(set.parcelsGeoJSON, set.incidentsGeoJSON, set);
      $("mapManagement").open = false;
    }catch(err){ toast("No se pudo cargar el conjunto: " + err.message); }
  }

  async function deleteNamedLayerSet(){
    const id = $("savedLayerSetSelect").value;
    if(!id) return;
    const set = await layerDb.get(id);
    if(!set || !confirm(`¿Eliminar del dispositivo el conjunto «${set.name}»? Esta acción no elimina los GeoJSON originales ni el historial.`)) return;
    try{
      if(state.activeLayerSetId === id || storage.get(LS.currentLayers)?.id === id){
        const parcels = state.activeLayerSetId === id ? state.parcelsGeoJSON : set.parcelsGeoJSON;
        const incidents = state.activeLayerSetId === id ? state.incidentsGeoJSON : set.incidentsGeoJSON;
        setActiveLayers(parcels,incidents,null,{dirty:true});
      }
      await layerDb.delete(id);
      await refreshLayerSets();
      updateLayerButtons();
    }catch(err){ toast("No se pudo eliminar el conjunto: " + err.message); }
  }

  function saveParcelsLayer(gj){
    setActiveLayers(gj,null,null,{dirty:true});
  }

  // Compatibilidad con nombre anterior.
  function saveMap(gj){ saveParcelsLayer(gj); }

  function saveIncidentsLayer(gj){
    if(!state.parcelsGeoJSON) throw new Error("Carga primero la capa de parcelas.");
    const name = $("layerSetName").value;
    setActiveLayers(state.parcelsGeoJSON,gj,null,{dirty:true});
    $("layerSetName").value = name;
  }

  function updateContinueAvailability(){
    $("continueAfterMap").disabled = !isValidParcelsGeoJSON(state.parcelsGeoJSON);
  }

  function renderParcelPreview(gj){
    const count = gj.features.filter(isParcelFeature).length;
    $("parcelListPreview").innerHTML = "";
    $("parcelListPreview").classList.add("hidden");
    $("mapLoadStatus").className = "status-card ok";
    $("mapLoadStatus").innerHTML = `<strong>PARCELAS.geojson cargado.</strong><br>${count} ${count === 1 ? "parcela detectada" : "parcelas detectadas"}.`;
    updateContinueAvailability();
  }

  function renderIncidentLayerStatus(gj){
    const count = Array.isArray(gj?.features) ? gj.features.length : 0;
    $("incidentLayerStatus").className = "status-card ok";
    $("incidentLayerStatus").innerHTML = `<strong>INCIDENCIAS_.geojson cargado.</strong><br>${count} incidencias importadas${count === 0 ? " (capa vacía)" : ""}.`;
  }

  function safePhoto99(photo){return typeof photo==="string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(photo)?photo:null;}
  function escapeHtml(s){
    return String(s ?? "").replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[m]));
  }

  function initLists(){
    const defaults = window.PAZO_BAION_DEFAULTS;
    const lists = storage.get(LS.lists, null) || {
      operators: defaults.operators,
      tractors: defaults.tractors,
      sprayers: defaults.sprayers,
      incidentTypes: defaults.incidentTypes
    };
    storage.set(LS.lists, lists);
    fillSelect("tractorSelect", lists.tractors);
    fillSelect("sprayerSelect", lists.sprayers);
    fillSelect("incidentType", lists.incidentTypes);
  }

  function fillSelect(id, arr){
    const el = $(id);
    el.innerHTML = arr.map(v => `<option>${escapeHtml(v)}</option>`).join("");
  }

  const listSelectId = { tractors:"tractorSelect", sprayers:"sprayerSelect" };
  const listLabel = { tractors:"tractor", sprayers:"atomizador/cisterna" };

  function normalizeListValue(value){
    return String(value || "").trim().replace(/\s+/g, " ");
  }

  function getTerminalOperator(){
    const name = storage.get(LS.terminalOperator, "");
    return typeof name === "string" ? normalizeListValue(name) : "";
  }

  function renderTerminalOperator(){
    const name = getTerminalOperator();
    const action = name ? "Cambiar" : "Configurar";
    $("terminalOperatorName").textContent = name || "Por configurar";
    $("changeTerminalOperator").textContent = action;
    $("changeTerminalOperator").setAttribute("aria-label", `${action} el operario del terminal`);
    $("dayOperatorName").textContent = name || "Por configurar";
  }

  function openTerminalOperator(afterSave=null){
    const previous = normalizeListValue(storage.get(LS.day,null)?.operator);
    const suggested = window.PAZO_BAION_DEFAULTS.operators.includes(previous) ? "" : previous;
    state.terminalOperatorDialog = {afterSave, trigger:document.activeElement};
    $("terminalOperatorInput").value = getTerminalOperator() || suggested;
    $("terminalOperatorModal").classList.remove("hidden");
    $("terminalOperatorInput").focus();
  }

  function closeTerminalOperator(){
    const trigger = state.terminalOperatorDialog?.trigger;
    $("terminalOperatorModal").classList.add("hidden");
    state.terminalOperatorDialog = null;
    trigger?.focus();
  }

  function saveTerminalOperator(event){
    event.preventDefault();
    const name = normalizeListValue($("terminalOperatorInput").value);
    if(!name){
      toast("Escribe el nombre del operario.");
      $("terminalOperatorInput").focus();
      return;
    }
    if(!storage.set(LS.terminalOperator,name)){
      toast("No se ha podido guardar el operario en este dispositivo.");
      return;
    }
    const afterSave = state.terminalOperatorDialog?.afterSave;
    closeTerminalOperator();
    renderTerminalOperator();
    afterSave?.();
  }

  function requireTerminalOperator(afterSave){
    if(getTerminalOperator()) return true;
    openTerminalOperator(afterSave);
    return false;
  }

  function addToList(key){
    const label = listLabel[key] || "elemento";
    const value = normalizeListValue(prompt(`Nuevo ${label}:`));
    if(!value) return;
    const lists = storage.get(LS.lists, {});
    lists[key] = Array.from(new Set([...(lists[key]||[]), value].filter(Boolean)));
    storage.set(LS.lists, lists);
    initLists();
    const selectId = listSelectId[key];
    if(selectId) $(selectId).value = value;
  }

  function editListItem(key){
    const selectId = listSelectId[key];
    const select = selectId ? $(selectId) : null;
    const current = select?.value || "";
    const label = listLabel[key] || "elemento";
    if(!current){ toast(`No hay ${label} seleccionado para editar.`); return; }
    const value = normalizeListValue(prompt(`Editar ${label}:`, current));
    if(!value || value === current) return;
    const lists = storage.get(LS.lists, {});
    const arr = lists[key] || [];
    lists[key] = Array.from(new Set(arr.map(v => v === current ? value : v).filter(Boolean)));
    storage.set(LS.lists, lists);
    initLists();
    if(selectId) $(selectId).value = value;
  }

  function deleteListItem(key){
    const selectId = listSelectId[key];
    const select = selectId ? $(selectId) : null;
    const current = select?.value || "";
    const label = listLabel[key] || "elemento";
    if(!current){ toast(`No hay ${label} seleccionado para eliminar.`); return; }
    if(!confirm(`¿Eliminar “${current}” de la lista de ${label}s?`)) return;
    const lists = storage.get(LS.lists, {});
    lists[key] = (lists[key] || []).filter(v => v !== current);
    storage.set(LS.lists, lists);
    initLists();
  }

  function localDayIso(d=new Date()){
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
  }

  function todayIso(){
    return localDayIso();
  }

  function formatDayDate(date=new Date()){
    const formatted = new Intl.DateTimeFormat("es-ES", {weekday:"long", day:"numeric", month:"long", year:"numeric"}).format(date);
    // Solo el día de la semana lleva inicial mayúscula; «de» y el mes permanecen en minúsculas.
    return formatted.replace(/^./u, letter => letter.toLocaleUpperCase("es-ES"));
  }

  function loadSavedDayConfig(){
    $("dayDateLabel").textContent = formatDayDate();
    renderTerminalOperator();
    const day = storage.get(LS.day, null);
    if(day){
      $("tractorSelect").value = day.tractor || $("tractorSelect").value;
      $("sprayerSelect").value = day.sprayer || $("sprayerSelect").value;
      // Las observaciones son específicas de cada jornada y no se arrastran de un día anterior.
      $("dayNotes").value = day.date === todayIso() ? (day.notes || "") : "";
      state.dayConfig = day;
    }
  }

  function closePreviousDayDialog(){
    $("previousDayModal").classList.add("hidden");
    $("previousDayHelpModal").classList.add("hidden");
  }

  function offerPreviousDayConfig(day){
    const prior = new Date(`${day.date}T12:00:00`);
    const dateLabel = Number.isFinite(prior.getTime())
      ? new Intl.DateTimeFormat("es-ES", {day:"numeric", month:"long", year:"numeric"}).format(prior)
      : String(day.date);
    $("previousDayMessage").textContent = `Hay una configuración de maquinaria guardada del ${dateLabel}. ¿Deseas utilizarla hoy o revisarla antes de preparar el trabajo?`;
    $("previousDayModal").classList.remove("hidden");
  }

  function usePreviousDayConfig(){
    const day = storage.get(LS.day, null);
    if(!day || !day.date || day.date === todayIso()){
      closePreviousDayDialog();
      prepareSelectedWork();
      return;
    }
    const cfg = {...day, date:todayIso(), operator:getTerminalOperator(), notes:""};
    if(!storage.set(LS.day, cfg)){
      toast("No se pudo guardar la nueva jornada. No se han modificado los datos anteriores.");
      return;
    }
    state.dayConfig = cfg;
    closePreviousDayDialog();
    loadSavedDayConfig();
    continueSelectedWorkSetup();
  }

  function modifyPreviousDayConfig(){
    closePreviousDayDialog();
    loadSavedDayConfig();
    show("screen-day-config");
  }

  function saveDayConfig(){
    if(!requireTerminalOperator(saveDayConfig)) return;
    const cfg = {
      date: todayIso(),
      operator: getTerminalOperator(),
      tractor: $("tractorSelect").value,
      sprayer: $("sprayerSelect").value,
      notes: $("dayNotes").value.trim()
    };
    if(!storage.set(LS.day, cfg)){
      toast("No fue posible guardar la jornada en este dispositivo. No se ha continuado para evitar una pérdida silenciosa.");
      return;
    }
    state.dayConfig = cfg;
    // Si la jornada se preparó desde la ficha de un pendiente, continuar esa ficha.
    const pending = state.pendingResumeAfterDay;
    state.pendingResumeAfterDay = null;
    if(pending && state.reportWork && state.reportWork.id === pending.id && !workIsCompleted(state.reportWork)){
      resumePendingWorkFromReport(pending.editPruning);
      return;
    }
    continueSelectedWorkSetup();
  }

  function ensureLeaflet(){
    if(!window.L){
      toast("No se pudo cargar el mapa. Revisa la conexión a internet.");
      return false;
    }
    return true;
  }

  function destroyMap(key, id){
    const existing = state.maps[key];
    if(existing){
      try { existing.off(); existing.remove(); } catch(err) { console.warn("No se pudo destruir mapa", key, err); }
      state.maps[key] = null;
    }
    const el = $(id);
    if(el){
      el.innerHTML = "";
      // Leaflet bloquea reutilizar un contenedor con _leaflet_id. Se limpia de forma explícita.
      try { delete el._leaflet_id; } catch {}
    }
  }

  function containerReady(id){
    const el = $(id);
    if(!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 120 && r.height > 120;
  }

  function makeMap(id, key, options={}){
    if(!ensureLeaflet()) return null;
    setAppHeight();
    destroyMap(key, id);
    const el = $(id);
    if(!el || !containerReady(id)){
      console.warn(`Contenedor de mapa sin tamaño estable: ${id}`);
    }
    const map = L.map(el, {
      zoomControl: false,
      attributionControl: true,
      trackResize: false,
      preferCanvas: true,
      fadeAnimation: false,
      zoomAnimation: false,
      markerZoomAnimation: false,
      inertia: true,
      ...options
    });
    const tile = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
      maxZoom: 22,
      maxNativeZoom: 18,
      attribution: "Tiles © Esri",
      keepBuffer: 6,
      updateWhenIdle: false,
      updateWhenZooming: false,
      crossOrigin: false
    }).addTo(map);
    map._pbgpsTile = tile;
    state.maps[key] = map;
    return map;
  }

  function stabilizeMap(map, bounds=null, padding=[25,25]){
    if(!map) return;
    const apply = (withFit=true) => {
      try{
        setAppHeight();
        map.invalidateSize({pan:false, debounceMoveend:false});
        if(withFit && bounds && bounds.isValid && bounds.isValid()) {
          map.fitBounds(bounds, { padding, animate:false, maxZoom: 19 });
        }
        if(map._pbgpsTile) map._pbgpsTile.redraw();
      }catch(err){ console.warn("Ajuste de mapa", err); }
    };
    apply(true);
    requestAnimationFrame(() => apply(true));
    requestAnimationFrame(() => requestAnimationFrame(() => apply(true)));
    [120, 300, 700, 1200].forEach((ms, i) => setTimeout(() => apply(i < 2), ms));
  }

  function waitForMapContainer(id, callback, tries=0){
    if(containerReady(id) || tries > 20){ callback(); return; }
    setTimeout(() => waitForMapContainer(id, callback, tries + 1), 50);
  }

  function parcelStyle(selected=false){
    return {
      color: selected ? "#fff4c7" : "#f4ecd1",
      weight: selected ? 4 : 3,
      opacity: 1,
      fillColor: selected ? "#8b8758" : "#25563a",
      fillOpacity: selected ? 0.34 : 0.18
    };
  }

  function incidentFeatureLabel(feature){
    const p = feature?.properties || {};
    return p.NAME || p.Name || p.name || p.NOMBRE || p.tipo || p.Tipo || p.TYPE || "Incidencia";
  }

  function importedIncidentStyle(){
    return { color: "#a8483a", weight: 3, opacity: .95, fillColor: "#a8483a", fillOpacity: .28 };
  }

  function drawImportedIncidents(map, key){
    if(!map || !state.incidentsGeoJSON) return;
    const layerKey = key || "importedIncidents";
    if(state.layers[layerKey]) state.layers[layerKey].remove();
    if(!isValidIncidentsGeoJSON(state.incidentsGeoJSON)) return;
    const savedIds=new Set(storage.get(LS.incidents,[]).map(i=>String(i.id||'')));
    state.layers[layerKey] = L.geoJSON(state.incidentsGeoJSON, {
      filter: feature => !savedIds.has(String(feature?.id||feature?.properties?.id||'---')),
      style: feature => ({...importedIncidentStyle(),color:getIncidentColor(incidentFeatureLabel(feature))}),
      pointToLayer: (feature, latlng) => L.circleMarker(latlng, {
        radius: 7, color:'#fff', weight:2,
        fillColor:getIncidentColor(incidentFeatureLabel(feature)),fillOpacity:1
      }),
      onEachFeature: (feature, layer) => {
        const label = incidentFeatureLabel(feature);
        layer.bindTooltip(escapeHtml(`Importada · ${label}`), { permanent:false, direction:"top", className:"imported-incident-label" });
      }
    }).addTo(map);
  }

  function parcelSelectionStyle(selected){
    return selected
      ? {color:"#37f0f2",weight:5,opacity:1,fillColor:"#14c9d2",fillOpacity:.38}
      : {color:"#f4ecd1",weight:2,opacity:.85,fillColor:"#25563a",fillOpacity:.10};
  }

  function parcelSelectionLabel(name,selected){
    const label = document.createElement("span");
    label.textContent = selected ? `✓ ${name}` : name;
    label.classList.toggle("v983-selected-parcel-name",selected);
    return label;
  }

  function setupAllMap(){
    if(!state.parcelsGeoJSON) return;
    waitForMapContainer("mapAll", () => {
      const map = makeMap("mapAll", "all", {zoomSnap:0});
      if(!map) return;
      state.layers.all = L.geoJSON(state.parcelsGeoJSON, {
        filter: isParcelFeature,
        style: feature => parcelSelectionStyle(state.selectedParcels.includes(feature)),
        interactive: true,
        onEachFeature: (feature, layer) => {
          const name = featureName(feature);
          const selected = state.selectedParcels.includes(feature);
          layer.bindTooltip(parcelSelectionLabel(name,selected), {permanent:true,direction:"center",className:"parcel-label"});
          layer.on("click", () => {
            const index = state.selectedParcels.indexOf(feature);
            if(index < 0) state.selectedParcels.push(feature);
            else state.selectedParcels.splice(index, 1);
            const selected = index < 0;
            layer.setStyle(parcelSelectionStyle(selected));
            layer.setTooltipContent(parcelSelectionLabel(name,selected));
            if(selected){
              layer.bringToFront();
              layer.openTooltip();
            }else layer.bringToBack();
            updateParcelSelection();
          });
        }
      }).addTo(map);
      const bounds = state.layers.all.getBounds && state.layers.all.getBounds().isValid() ? state.layers.all.getBounds() : getBoundsFromGeoJSON(state.parcelsGeoJSON);
      if(bounds) stabilizeMap(map, bounds, [34,34]);
      state.layers.all.eachLayer(layer=>{
        if(state.selectedParcels.includes(layer.feature)){
          layer.bringToFront();
          layer.openTooltip();
        }
      });
      drawImportedIncidents(map, "allImportedIncidents");
      drawSavedIncidentMarkers(map,'allRecordedIncidents');
      if(state.layers.allImportedIncidents) state.layers.allImportedIncidents.bringToFront();
      updateParcelSelection();
    });
  }

  function clearParcelSelection(){
    state.selectedFeature = null;
    state.selectedParcelName = "";
    state.selectedParcels = [];
    state.historyScope = null;
    state.repeatWorkType = "";
  }

  function updateParcelSelection(){
    const count = state.selectedParcels.length;
    $("confirmParcelSelection").disabled = !count;
    const names = state.selectedParcels.map(featureName);
    $("parcelSelectInfo").textContent = count
      ? `${count === 1 ? "Seleccionada" : count + " seleccionadas"} · ${names.join(" · ")}`
      : "Selecciona una o varias parcelas.";
    $("parcelSelectInfo").title = names.join(" · ");
  }

  function setCurrentParcel(feature){
    if(state.selectedFeature !== feature) state.navigationRevision++;
    state.selectedFeature = feature;
    state.selectedParcelName = feature ? featureName(feature) : "";
    $("selectedParcelName").textContent = state.selectedParcelName;
  }

  function renderWorkTypeSelection(){
    const parcels = state.selectedParcels;
    if(!parcels.includes(state.selectedFeature)) setCurrentParcel(parcels[0]);
    const multiple = parcels.length > 1;
    const choice = $("workParcelSelect");
    choice.replaceChildren();
    parcels.forEach((feature,index)=>{
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = featureName(feature);
      choice.append(option);
    });
    choice.value = String(parcels.indexOf(state.selectedFeature));
    $("workParcelChoice").classList.toggle("hidden", !multiple);
    $("workTypeParcel").textContent = multiple ? `${parcels.length} parcelas seleccionadas` : state.selectedParcelName;
    $("openParcelHistory").textContent = multiple ? "Historial de las parcelas seleccionadas" : "Historial de la parcela";
    const repeat = $("repeatWorkType");
    repeat.classList.toggle("hidden", !multiple || !state.repeatWorkType);
    repeat.textContent = `Continuar con ${state.repeatWorkType}`;
    const pending = getHistoryEntries().filter(w=>!workIsCompleted(w) && workMatchesParcel(w,state.selectedFeature,state.activeLayerSetId))
      .sort((a,b)=>historicWorkTimestamp(b)-historicWorkTimestamp(a))[0];
    const resume = $("resumeParcelWork");
    resume.classList.toggle("hidden", !pending);
    if(pending){
      $("resumeParcelWorkTitle").textContent = `Retomar ${pending.type || "trabajo"} pendiente`;
      const parcelName = pending.parcel || state.selectedParcelName;
      const day = pending.day?.date;
      const timestamp = toMs(pending.startedAt) || toMs(pending.finalSnapshot?.startedAt)
        || (day ? toMs(`${day}T12:00:00`) : null) || historicWorkTimestamp(pending);
      const date = new Date(timestamp);
      const dateLabel = timestamp && Number.isFinite(date.getTime()) ? formatDayDate(date) : "Fecha sin registrar";
      $("resumeParcelWorkDetail").textContent = [parcelName,dateLabel].filter(Boolean).join(" · ");
      resume.onclick = ()=>openParcelHistory(pending);
    }else resume.onclick = null;
  }

  function openParcelHistory(pending=null){
    state.historyScope = {parcels:state.selectedParcels.slice(), layerSetId:state.activeLayerSetId};
    state.historyReturnTo = "screen-work-type";
    state.historyFilter = state.historyCampaign = state.historyWorkType = "all";
    upsertPendingWorkInHistory();
    if(pending) openReportForWork(pending,"history");
    else show("screen-history");
  }

  function setupParcelMap(){
    if(!state.selectedFeature) return;
    waitForMapContainer("mapParcel", () => {
      const map = makeMap("mapParcel", "parcel");
      if(!map) return;
      state.layers.parcelAll = L.geoJSON(state.parcelsGeoJSON, {
        filter: isParcelFeature,
        style: { color:"#ffffff", weight:1, fillOpacity:.06, opacity:.35 }
      }).addTo(map);
      state.layers.parcelSelected = L.geoJSON(state.selectedFeature, { style: parcelStyle(true) }).addTo(map).bringToFront();
      state.layers.parcelSelected.bindTooltip(escapeHtml(state.selectedParcelName), { permanent:true, direction:"center", className:"parcel-label selected" });
      drawImportedIncidents(map, "parcelImportedIncidents");
      drawParcelIncidentMarkers(map);
      const b = state.layers.parcelSelected.getBounds();
      if(b.isValid()) stabilizeMap(map, b, [42,42]);
    });
  }

  function incidentMatches(i,parcel){
    if(i.parcelLayerSetId!=null && String(i.parcelLayerSetId)!==String(state.activeLayerSetId))return false;
    if(i.parcelId!=null && state.selectedFeature && parcel)return String(i.parcelId)===parcelIdentity(state.selectedFeature)||parcelAliases(state.selectedFeature).includes(String(i.parcelId));
    if(i.parcelId!=null && !parcel)return !!state.parcelsGeoJSON?.features.some(f=>parcelIdentity(f)===String(i.parcelId)||parcelAliases(f).includes(String(i.parcelId)));
    return !parcel||i.parcel===parcel;
  }
  function drawSavedIncidentMarkers(map,key,parcel=null){
    if(!map)return;
    if(state.layers[key])state.layers[key].remove();
    state.layers[key]=L.layerGroup().addTo(map);
    const list=storage.get(LS.incidents,[]).filter(i=>incidentMatches(i,parcel)&&isValidRoutePoint(i));
    list.forEach(inc=>L.circleMarker([Number(inc.lat),Number(inc.lng)],{
      radius:7,color:'#fff',weight:2,fillColor:getIncidentColor(inc.type),fillOpacity:1
    }).bindTooltip(escapeHtml(`Registrada · ${inc.type} · ${inc.status||'—'}`)).addTo(state.layers[key]));
  }

  function drawParcelIncidentMarkers(map){
    if(state.layers.parcelIncidents) state.layers.parcelIncidents.remove();
    state.layers.parcelIncidents = L.layerGroup().addTo(map);
    const incidents = storage.get(LS.incidents, []).filter(i => incidentMatches(i,state.selectedParcelName) && isValidRoutePoint(i));
    incidents.forEach(inc => {
      L.circleMarker([inc.lat, inc.lng], {
        radius: 8, color: "#fff", weight: 2, fillColor: getIncidentColor(inc.type), fillOpacity: 1
      }).bindTooltip(escapeHtml(`${inc.type} · ${inc.status}`), { permanent:false }).addTo(state.layers.parcelIncidents);
    });
  }

  function chooseWorkType(type){
    if(!state.selectedFeature) return show("screen-parcel-select");
    state.workType = type;
    state.treatmentDraft = null;
    state.gpsCalibration = null;
    $("workHeader").textContent = `${state.selectedParcelName} · ${state.workType}`;
    prepareSelectedWork();
  }

  function prepareSelectedWork(){
    if(!requireTerminalOperator(prepareSelectedWork)) return;
    if(isPruningWork({type:state.workType})) return continueSelectedWorkSetup();
    const day = storage.get(LS.day, null);
    if(day?.date === todayIso()){
      state.dayConfig = day;
      continueSelectedWorkSetup();
    }else if(day?.date){
      offerPreviousDayConfig(day);
    }else{
      loadSavedDayConfig();
      show("screen-day-config");
    }
  }

  async function continueSelectedWorkSetup(){
    if(isPruningWork({type:state.workType})){
      const parcel = state.selectedFeature;
      await state.archiveReady;
      if(parcel!==state.selectedFeature || !isPruningWork({type:state.workType}) || !document.querySelector("#screen-work-type.active")) return;
      const pending = pruningHistoryEntries().filter(w=>!workIsCompleted(w) && workMatchesParcel(w,state.selectedFeature,state.activeLayerSetId))
        .sort((a,b)=>(lastKnownWorkAt(b) || historicWorkTimestamp(b))-(lastKnownWorkAt(a) || historicWorkTimestamp(a)))[0];
      if(!pending) return startWorkShell();
      const resumed = activatePendingWork({...pending,parcelFeature:pending.parcelFeature || state.selectedFeature});
      if(resumed){
        state.repeatWorkType = resumed.type;
        show("screen-work");
      }
      return;
    }
    if(isPhytosanitaryWorkType(state.workType)) openTreatmentSetup();
    else show("screen-gps-calibration");
  }

  function resetGpsCalibrationUi(){
    state.gpsCalibration = null;
    $("gpsQualityText").className = "status-card muted";
    $("gpsQualityText").textContent = "Pulsa iniciar comprobación.";
    $("gpsQualityDial").className = "gps-dial";
    $("runGpsCalibration").disabled = false;
    $("startAfterCalibration").disabled = true;
    $("forceStartWork").classList.add("hidden");
    $("gpsSamples").textContent = "0";
    $("gpsBest").textContent = "—";
    $("gpsAvg").textContent = "—";
    $("gpsAccuracyValue").textContent = "—";
  }

  async function runGpsCalibration(){
    resetGpsCalibrationUi();
    const request = Symbol("calibración");
    state.gpsCalibrationRequest = request;
    const samples = [];
    $("gpsQualityText").textContent = "Tomando muestras GPS durante unos segundos...";
    $("runGpsCalibration").disabled = true;
    if(!navigator.geolocation){
      $("gpsQualityText").className = "status-card bad";
      $("gpsQualityText").textContent = "Este navegador no permite geolocalización.";
      $("runGpsCalibration").disabled = false;
      return;
    }

    const endAt = Date.now() + 10000;
    const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 7000 };

    const collect = () => new Promise(resolve => {
      navigator.geolocation.getCurrentPosition(pos => resolve(pos), err => resolve({error: err}), options);
    });

    while(Date.now() < endAt && state.gpsCalibrationRequest === request){
      const pos = await collect();
      if(state.gpsCalibrationRequest !== request) return;
      if(pos && !pos.error){
        const acc = pos.coords.accuracy;
        samples.push({ 
          lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: acc, 
          speed: pos.coords.speed, time: pos.timestamp 
        });
        const best = Math.min(...samples.map(s => s.accuracy));
        const avg = samples.reduce((a,s)=>a+s.accuracy,0)/samples.length;
        $("gpsSamples").textContent = String(samples.length);
        $("gpsBest").textContent = formatMeters(best);
        $("gpsAvg").textContent = formatMeters(avg);
        $("gpsAccuracyValue").textContent = formatMeters(acc);
      }
      await new Promise(r => setTimeout(r, 900));
    }

    if(state.gpsCalibrationRequest !== request) return;
    const last = samples.at(-1);
    const best = samples.length ? Math.min(...samples.map(s=>s.accuracy)) : Infinity;
    const avg = samples.length ? samples.reduce((a,s)=>a+s.accuracy,0)/samples.length : Infinity;
    const cls = gpsClass(best);
    state.gpsCalibration = { samples: samples.length, best, avg, last, quality: cls.label, forced: false, at: new Date().toISOString() };

    const dial = $("gpsQualityDial");
    dial.className = "gps-dial " + cls.cls;
    $("gpsQualityText").className = "status-card " + (["good","accept"].includes(cls.cls) ? "ok" : cls.cls === "warn" ? "warn" : "bad");
    $("gpsQualityText").innerHTML = `<strong>GPS ${cls.label}</strong><br>Mejor precisión: ${formatMeters(best)} · Media: ${formatMeters(avg)}`;

    if(["Buena","Aceptable"].includes(cls.label)){
      $("startAfterCalibration").disabled = false;
      $("forceStartWork").classList.add("hidden");
    } else {
      $("startAfterCalibration").disabled = true;
      $("forceStartWork").classList.remove("hidden");
    }
    $("runGpsCalibration").disabled = false;
  }

  async function startWorkShell(forced=false){
    if(state._startingNewWork)return;
    if(!requireTerminalOperator(()=>startWorkShell(forced))) return;
    const {selectedFeature,selectedParcelName,activeLayerSetId,workType,treatmentDraft,navigationRevision} = state;
    if(!selectedFeature) return;
    const unchanged = () => state.navigationRevision === navigationRevision && state.selectedFeature === selectedFeature &&
      state.activeLayerSetId === activeLayerSetId && state.workType === workType && state.treatmentDraft === treatmentDraft &&
      !state.importingArchive;
    state._startingNewWork=true;
    try{
    if(!ensureNoUnsecuredWork("iniciar un nuevo trabajo")) return;
    const pruning = isPruningWork({type:workType});
    const operator = getTerminalOperator();
    const calibration = pruning ? null : {
      ...(state.gpsCalibration || {samples:0, best:Infinity, avg:Infinity, quality:"No comprobado", at:new Date().toISOString()}),
      forced
    };
    let treatment={};
    if(isPhytosanitaryWorkType(workType)){
      try{treatment=await allocateTreatment();}
      catch(err){toast('No se puede asignar número de tratamiento: '+err.message);return;}
    }
    if(!unchanged()) return;

    const createdAt = Date.now();
    const uniqueId = globalThis.crypto?.randomUUID?.() ||
      Array.from(globalThis.crypto.getRandomValues(new Uint32Array(4)),part=>part.toString(16).padStart(8,"0")).join("");
    state.work = {
      ...treatment,
      createdAt,
      id: `trabajo-${createdAt}-${uniqueId}`,
      parcel: selectedParcelName,
      parcelId: parcelIdentity(selectedFeature),
      parcelLayerSetId: activeLayerSetId,
      parcelFeature: selectedFeature,
      type: workType,
      activeOperator: operator,
      day: pruning
        ? {date:todayIso(), operator}
        : {...(state.dayConfig || storage.get(LS.day, {})), operator},
      status: "preparado",
      startedAt: null,
      finishedAt: null,
      lastSegmentAt: null,
      pausedAt: null,
      stoppedMs: 0,
      activeMs: 0,
      distanceM: 0,
      refills: 0,
      stops: 0,
      gpsCalibration: calibration,
      ...(pruning ? {pruningSegments:[]} : {}),
      routeFormat:99, routePart:1,
      pointsOriginal: [],
      pointsClean: [],
      events: [],
      incidents: [],
      gpsStats: { bad:0, doubtful:0, discarded:0, best:Infinity, worst:0, sum:0, count:0 },
      windReadings: [],
      windMode: isPhytosanitaryWorkType(workType) ? "automatico_30_min" : "no_aplicable",
      windSource: isPhytosanitaryWorkType(workType) ? WIND_SOURCE_NAME : null,
      segments: [],
      stopLog: [],
      currentSegmentId: null,
      currentStopId: null,
      nextWindPromptAt: null,
      lastGpsAt: null,
      lastEventAt: null,
      finalSnapshot: null,
      forcedStart: forced
    };
    state.gpsCalibration = calibration;
    if(!saveActiveSnapshot(state.work) || !await flushActive()){
      toast("No se puede iniciar el trabajo: el navegador no permite guardar su ficha activa.");
      state.work = null;
      return;
    }
    state.reportWork = null;
    state.reportOrigin = "work";
    state.repeatWorkType = state.work.type;
    if(state.work.treatmentNumber)$('workHeader').textContent=`${treatmentCaption(state.work)} · ${state.work.parcel}`;
    resetLiveUi();
    show("screen-work");
    }finally{state._startingNewWork=false;}
  }

  function setupWorkMap(){
    if(!state.work) return;
    const work = state.work;
    const feature = work.parcelFeature || resolveWorkParcel(work);
    if(feature){
      state.selectedFeature = feature;
      state.work.parcelFeature = state.work.parcelFeature || feature;
    }
    waitForMapContainer("mapWork", () => {
      if(state.work !== work) return;
      const map = makeMap("mapWork", "work");
      if(!map) return;
      if(feature){
        state.layers.workParcel = L.geoJSON(feature, { style: parcelStyle(true) }).addTo(map).bringToFront();
        const b = state.layers.workParcel.getBounds();
        if(b.isValid()) stabilizeMap(map, b, [42,42]);
      }
      if(workUsesActiveLayers(work,feature)) drawImportedIncidents(map, "workImportedIncidents");
      updateRouteLayers();
      if(isPruningWork(state.work)) startPruningLocation();
    });
  }

  function setWorkStateUi(label){
    updateWakeLock();
    const icon = $("workStateIcon");
    $("workStateLabel").textContent = label;
    if(!icon) return;
    icon.className = "metric-icon state-icon";
    if(label === "Trabajando"){
      icon.textContent = "▶";
      icon.classList.add("is-working");
    }else if(label === "Parado"){
      icon.textContent = "■";
      icon.classList.add("is-paused");
    }else if(label === "Finalizado"){
      icon.textContent = "■";
      icon.classList.add("is-ended");
    }else{
      icon.textContent = "○";
    }
  }

  function resetLiveUi(){
    $("beginWorkBtn").classList.remove("hidden");
    $("stopWorkBtn").classList.add("hidden");
    $("continueWorkBtn").classList.add("hidden");
    setWorkStateUi("Preparado");
    state.liveSpeedKmh = null;
    $("liveSpeed").textContent = "0,0";
    $("partialTime").textContent = "00:00";
    $("totalTime").textContent = "00:00";
    $("liveActiveTime").textContent="00:00";$("livePauseTime").textContent="00:00";
    $("distanceKm").textContent = "0,00";
    $("liveAccuracy").textContent = "—";
    $("refillCount").textContent = "0";
    updateWindUi();
  }


  function prepareWorkScreenFromState(){
    if(!state.work) return;
    if(isPruningWork(state.work) && state.work.status === "pendiente"){
      state.work.status = state.work.startedAt ? "parado" : "preparado";
    }
    ensureTimeline(state.work);
    recoverRouteForReport(state.work);

    state.selectedParcelName = state.work.parcel || state.selectedParcelName || "Parcela sin nombre";
    state.workType = state.work.type || state.workType || "Trabajo sin tipo";
    state.selectedFeature = state.work.parcelFeature || resolveWorkParcel(state.work);
    if(state.selectedFeature) state.work.parcelFeature = state.work.parcelFeature || state.selectedFeature;
    state.gpsCalibration = isPruningWork(state.work) ? null : state.work.gpsCalibration || state.gpsCalibration;

    const headerText = `${state.selectedParcelName} · ${state.workType}`;
    if($("workHeader")) $("workHeader").textContent = headerText;
    if($("selectedParcelName")) $("selectedParcelName").textContent = state.selectedParcelName;
    if($("workTypeParcel")) $("workTypeParcel").textContent = state.selectedParcelName;

    $("distanceKm").textContent = ((state.work.distanceM || 0)/1000).toFixed(2).replace(".", ",");
    $("refillCount").textContent = String(state.work.refills || 0);

    if(workIsCompleted(state.work)){
      $("beginWorkBtn").classList.add("hidden");
      $("stopWorkBtn").classList.add("hidden");
      $("continueWorkBtn").classList.add("hidden");
      setWorkStateUi("Finalizado");
      stopGpsWatch();
    } else if(state.work.status === "parado"){
      $("beginWorkBtn").classList.add("hidden");
      $("stopWorkBtn").classList.add("hidden");
      $("continueWorkBtn").classList.remove("hidden");
      setWorkStateUi("Parado");
      if(state.work.interruptionPending)$("workStateLabel").textContent="Interrupción técnica · confirmar al continuar";
    } else if(state.work.status === "trabajando" || (!isPruningWork(state.work) && state.work.startedAt)){
      state.work.status = "trabajando";
      $("beginWorkBtn").classList.add("hidden");
      $("stopWorkBtn").classList.remove("hidden");
      $("continueWorkBtn").classList.add("hidden");
      setWorkStateUi("Trabajando");
      startGpsWatch();
    } else {
      $("beginWorkBtn").classList.remove("hidden");
      $("stopWorkBtn").classList.add("hidden");
      $("continueWorkBtn").classList.add("hidden");
      setWorkStateUi("Preparado");
    }

    if(state.work?.treatmentNumber)$('workHeader').textContent=`${treatmentCaption(state.work)} · ${state.work.parcel}`;
    updateLiveStats();
    updateRouteLayers();
    updateWindControls();
    if(!state.tickerStarted){
      state.tickerStarted = true;
      tick();
    }
  }

  function setPendingActionBusy(busy){
    const resume = $("resumePendingWorkBtn");
    const finish = $("finishPendingWorkBtn");
    if(resume) resume.disabled = !!busy;
    if(finish) finish.disabled = !!busy;
  }

  function activatePendingWork(w){
    if(!w || workIsCompleted(w) || state.finishingWorks.has(w.id) || state.importingArchive) return null;
    const current = state.work;
    const archived = getHistoryEntries().find(work=>work.id === w.id);
    const active = getActiveRecord(w.id);
    const live = current?.id === w.id ? current : null;
    const latest = mergeWorkSnapshots([w],[archived],[active],[live]).get(w.id);
    if(!latest || workIsCompleted(latest)) return null;
    if(current && current.id !== w.id && !ensureNoUnsecuredWork("retomar otro trabajo")) return null;
    state.work = clonePlain({...latest,parcelFeature:latest.parcelFeature || resolveWorkParcel(latest) || w.parcelFeature || null});
    const lastPhase = sortedTimelineEvents(state.work).slice(-1)[0]?._kind;
    if(state.work.startedAt && ["trabajando","pendiente"].includes(state.work.status) && (state.work.status === "trabajando" || lastPhase === "start" || lastPhase === "resume" || !lastPhase)){
      state.work.status = "trabajando";
      closeInterruptedWork(state.work, lastKnownWorkAt(state.work) || Date.now(), "Recuperación de trabajo pendiente");
    }
    ensureTimeline(state.work);
    recoverRouteForReport(state.work);
    // Una ficha pendiente nunca vuelve a iniciar GPS sola.
    state.work.status = state.work.startedAt ? "parado" : "preparado";
    state.work.activeOperator = getTerminalOperator();
    const day = storage.get(LS.day,null);
    if(!isPruningWork(state.work) && day?.date === todayIso()){
      state.work.activeDay = {...day, operator:state.work.activeOperator};
    }
    if(!persistActiveWork()){
      state.work = current?.id === w.id ? current : null;
      toast("No se pudo guardar la ficha activa en el dispositivo.");
      return null;
    }
    state.reportWork = null;
    state.reportOrigin = "work";
    state.reportHistoryIndex = null;
    prepareWorkScreenFromState();
    if(!saveHistorySnapshot(state.work)){
      toast("El trabajo pendiente sigue en memoria activa, pero no se ha podido actualizar el historial.");
    }
    return state.work;
  }

  function resumePendingWorkFromReport(editPruning=false){
    const pending = getReportWork();
    if(!pending || workIsCompleted(pending)) return;
    if(!requireTerminalOperator(()=>resumePendingWorkFromReport(editPruning))) return;
    if(isPruningWork(pending) && state.work?.id === pending.id && state.work.status === "trabajando"){
      if(editPruning) openPruningEditor("screen-work");
      else show("screen-work");
      return;
    }
    const day = storage.get(LS.day, null);
    if(!isPruningWork(pending) && day?.date !== todayIso()){
      state.pendingResumeAfterDay = {id:pending.id,editPruning};
      toast("Para reanudar este trabajo pendiente, confirma primero la configuración de la jornada de hoy. La ficha permanece guardada en el historial.");
      closePreviousDayDialog();
      loadSavedDayConfig();
      show("screen-day-config");
      return;
    }
    // La ficha conserva su geometría; no se obliga a cargar de nuevo todas las capas para leerla.
    if(!pending.parcelFeature && !resolveWorkParcel(pending)){
      toast("Este trabajo no incluye la geometría de su parcela. Carga primero las capas correspondientes antes de reanudarlo.");
      show("screen-map-load");
      return;
    }
    const w = activatePendingWork(pending);
    if(!w) return;
    if(isPruningWork(w)){
      state.repeatWorkType = w.type;
      if(editPruning) return openPruningEditor("screen-work");
    }
    show("screen-work");
  }

  async function finishPendingWorkFromReport(){
    const w = getReportWork();
    if(!w || workIsCompleted(w) || state.finishingWorks.has(w.id)) return;
    if(isPruningWork(w)) return resumePendingWorkFromReport(true);
    if(!requireTerminalOperator(finishPendingWorkFromReport)) return;
    if(!confirm("¿Terminar ahora este trabajo pendiente y generar informe definitivo?")) return;
    const activated = state.work?.id === w.id ? state.work : activatePendingWork(w);
    if(activated) await finishWork(activated,"Trabajo finalizado desde ficha pendiente");
  }

  async function finishWork(work, notes){
    if(state.finishingWorks.has(work.id) || workIsCompleted(work)) return;
    const now = Date.now();
    if(!resolveInterruption(work,now))return;
    state.finishingWorks.set(work.id,now);
    work.pendingFinishAt = now;
    work.pendingFinishNotes = notes;
    setPendingActionBusy(true);
    try{
      if(work.status === "trabajando"){
        closeWorkSegment(now,"Fin de tratamiento",work);
        stopGpsWatch();
      }
      persistActiveWork();
      const position = resolveEventPosition(work);
      const wind = shouldTrackWindForWork(work) ? recordAutomaticWind("fin",{},work) : null;
      const [p] = await Promise.all([position,wind]);
      completeRecordedFinish(work,p);
      if(state.work === work){
        stopGpsWatch();
        if(document.querySelector("#screen-work.active")){
          $("stopWorkBtn").classList.add("hidden");
          $("continueWorkBtn").classList.add("hidden");
          $("beginWorkBtn").classList.add("hidden");
          setWorkStateUi("Finalizado");
          updateLiveStats();
        }
      }
      if(!await saveFinishedWork(work)){storageWarning("Cierre no confirmado");return;}
      if(document.querySelector("#screen-history.active")) renderHistory();
      const viewingWork = document.querySelector("#screen-work.active") || document.querySelector("#screen-report.active");
      if(state.work === work && viewingWork && (!state.reportWork || state.reportWork.id === work.id)){
        state.reportWork = normalizeWorkForReport(work,"work");
        state.reportOrigin = "work";
        resetReportTabs();
        show("screen-report");
      }else if(state.reportWork?.id === work.id && document.querySelector("#screen-report.active")){
        state.reportWork = normalizeWorkForReport(work,state.reportOrigin);
        renderReport();
      }
    } finally {
      state.finishingWorks.delete(work.id);
      const viewedId = state.reportWork?.id || state.work?.id;
      setPendingActionBusy(state.finishingWorks.has(viewedId));
    }
  }

  function completeRecordedFinish(work,position=null){
    const at = toMs(work.pendingFinishAt);
    if(!at || workIsCompleted(work)) return;
    addEvent("Fin de tratamiento","Punto final",work.pendingFinishNotes || "Trabajo finalizado",position,at,work);
    work.status = "finalizado";
    work.finishedAt = at;
    delete work.pendingFinishAt;
    delete work.pendingFinishNotes;
  }

  function timeLabelFromMs(ms){
    return new Date(ms).toLocaleTimeString("es-ES", {hour:"2-digit", minute:"2-digit"});
  }

  function dateTimeLabelFromMs(ms){
    return ms ? new Date(ms).toLocaleString("es-ES") : "—";
  }

  function toMs(value){
    if(value === null || value === undefined || value === "") return null;
    if(typeof value === "number" && isFinite(value)) return value;
    const n = Number(value);
    if(isFinite(n) && String(value).trim() !== "") return n;
    const d = new Date(value);
    const t = d.getTime();
    return isFinite(t) ? t : null;
  }

  function eventMs(ev){
    return toMs(ev?.at) || toMs(ev?.time) || null;
  }

  function lastKnownWorkAt(w){
    if(!w) return null;
    const times = [];
    const push = v => { const n = toMs(v); if(isFinite(n)) times.push(n); };
    push(w.startedAt);
    push(w.finishedAt);
    push(w.lastGpsAt);
    push(w.lastActiveTickAt);
    push(w.lastEventAt);
    push(w.pruningCheckpointAt);
    push(w.pausedAt);
    (w.segments || []).forEach(seg => { push(seg.startAt); push(seg.endAt); });
    (w.stopLog || []).forEach(stop => { push(stop.at); push(stop.resumedAt); });
    (w.events || []).forEach(ev => push(eventMs(ev)));
    (w.pointsOriginal || []).forEach(pt => {if(w.routeFormat!==99||pt.quality==="valido")push(pt.time);});
    (w.pointsClean || []).forEach(pt => push(pt.time));
    return times.length ? Math.max(...times) : null;
  }

  function reportClock(w, now=Date.now()){
    if(!w) return now;
    if(workIsCompleted(w)) return toMs(w.finishedAt) || toMs(w.finalSnapshot?.finishedAt) || lastKnownWorkAt(w) || now;
    if(state.finishingWorks.has(w.id)) return state.finishingWorks.get(w.id);
    // En informes provisionales no se usa Date.now() para evitar que un trabajo abierto
    // siga sumando horas si la app quedó en segundo plano o no se cerró correctamente.
    return lastKnownWorkAt(w) || now;
  }

  function liveClock(w, now=Date.now()){
    if(!w) return now;
    if(workIsCompleted(w)) return reportClock(w, now);
    return state.finishingWorks.get(w.id) ?? now;
  }

  function eventKind(ev){
    const t = String(ev?.type || "").toLowerCase();
    if(t.includes("comienzo")) return "start";
    if(t.includes("continu")) return "resume";
    if(t.includes("parada") || t === "interrupción técnica") return "stop";
    if(t.includes("fin")) return "finish";
    return "";
  }

  function sortedTimelineEvents(w){
    return (Array.isArray(w?.events) ? w.events : [])
      .map(ev => ({...ev, _ms:eventMs(ev), _kind:eventKind(ev)}))
      .filter(ev => ev._ms && ev._kind)
      .sort((a,b) => a._ms - b._ms);
  }

  function stopReasonFromEvent(ev){
    return String(ev?.label || ev?.notes || ev?.type || "Parada").trim() || "Parada";
  }

  function buildTimelineFromEvents(w, clock=Date.now(), options={}){
    const events = sortedTimelineEvents(w);
    const startEv = events.find(ev => ev._kind === "start");
    const started = toMs(w?.startedAt) || startEv?._ms || null;
    if(!started) return null;

    const clockMs = toMs(clock) || Date.now();
    let finished = toMs(w?.finishedAt) || toMs(w?.finalSnapshot?.finishedAt) || null;
    const finishEv = events.slice().reverse().find(ev => ev._kind === "finish");
    if(!finished && finishEv) finished = finishEv._ms;
    const endLimit = finished || clockMs;
    const includeOpen = options.includeOpen !== false;

    let phase = "active";
    let cursor = started;
    let stopOpenedBy = null;
    const segments = [];
    const stops = [];
    let activeMs = 0;
    let stoppedMs = 0;

    const addSegment = (start, end, reason="") => {
      start = toMs(start); end = toMs(end);
      if(!start || !end || end < start) return;
      const ms = Math.max(0, end - start);
      activeMs += ms;
      segments.push({
        id: "seg-evt-" + start + "-" + segments.length,
        index: segments.length + 1,
        startAt: start,
        startLabel: timeLabelFromMs(start),
        endAt: end,
        endLabel: timeLabelFromMs(end),
        activeMs: ms,
        closeReason: reason || ""
      });
    };

    const addStop = (start, end, ev=null) => {
      start = toMs(start); end = toMs(end);
      if(!start || !end || end < start) return;
      const interruption = ev?.type === "Interrupción técnica" || ev?.excludedFromStoppedTime || /interrupci[oó]n|reapertura|cambio de parcela\/conjunto/i.test(stopReasonFromEvent(ev));
      const confirmed=Number.isFinite(ev?.technicalWorkedMs);
      const worked=confirmed?Math.min(end-start,ev.technicalWorkedMs):0;
      if(confirmed)activeMs+=worked;
      const ms = interruption && !confirmed ? 0 : Math.max(0, end - start - worked);
      stoppedMs += ms;
      stops.push({
        id: "stop-evt-" + start + "-" + stops.length,
        eventId: ev?.id || null,
        at: start,
        timeLabel: timeLabelFromMs(start),
        reason: stopReasonFromEvent(ev),
        refillNumber: ev?.refillNumber || null,
        resumedAt: end,
        resumedLabel: timeLabelFromMs(end),
        stoppedMs: ms,
        technicalWorkedMs:worked,
        technicalInterruption:!!interruption,
        excludedFromStoppedTime: interruption && !confirmed
      });
    };

    for(const ev of events){
      const ms = ev._ms;
      if(ms < started) continue;
      if(finished && ms > finished) continue;
      if(ev._kind === "start") continue;

      if(ev._kind === "stop"){
        if(phase === "active") addSegment(cursor, ms, stopReasonFromEvent(ev));
        else if(phase === "stopped" && ev.pruningCheckpoint) addStop(cursor, ms, stopOpenedBy);
        else continue;
        phase = "stopped";
        cursor = ms;
        stopOpenedBy = ev;
        continue;
      }

      if(ev._kind === "resume"){
        if(phase === "stopped"){
          addStop(cursor, ms, stopOpenedBy);
          phase = "active";
          cursor = ms;
          stopOpenedBy = null;
        }
        continue;
      }

      if(ev._kind === "finish"){
        finished = ms;
        if(phase === "active") addSegment(cursor, ms, ev.label || "Fin");
        else if(phase === "stopped") addStop(cursor, ms, stopOpenedBy || ev);
        phase = "finished";
        cursor = ms;
        stopOpenedBy = null;
        break;
      }
    }

    if(includeOpen && phase !== "finished"){
      if(phase === "active" && (w?.status === "trabajando" || finished)){
        addSegment(cursor, endLimit, finished ? "Fin" : "en curso");
      } else if(phase === "stopped" && (w?.status === "parado" || finished)){
        addStop(cursor, endLimit, stopOpenedBy);
      }
    }

    const elapsedEnd = finished || (includeOpen ? endLimit : lastKnownWorkAt(w) || endLimit);
    const excludedGapMs = stops.filter(x=>x.excludedFromStoppedTime).reduce((sum,x)=>sum+Math.max(0,(toMs(x.resumedAt)||elapsedEnd) - (toMs(x.at)||elapsedEnd)),0);
    return {
      source: "events",
      startedAt: started,
      finishedAt: finished,
      activeMs: Math.max(0, activeMs),
      stoppedMs: Math.max(0, stoppedMs),
      elapsedMs: started ? Math.max(0, elapsedEnd - started - excludedGapMs) : Math.max(0, activeMs + stoppedMs),
      segments,
      stops,
      currentActiveMs: phase === "active" && includeOpen ? Math.max(0, endLimit - cursor) : 0,
      currentStoppedMs: phase === "stopped" && includeOpen && !stopOpenedBy?.excludedFromStoppedTime ? Math.max(0, endLimit - cursor) : 0
    };
  }

  function buildTimelineFromLogs(w, clock=Date.now(), options={}){
    ensureTimeline(w);
    const clockMs = toMs(clock) || Date.now();
    const started = toMs(w?.startedAt) || toMs((w?.segments || [])[0]?.startAt) || null;
    const finished = toMs(w?.finishedAt) || toMs(w?.finalSnapshot?.finishedAt) || null;
    const includeOpen = options.includeOpen !== false;
    const endLimit = finished || clockMs;

    const segments = (w?.segments || []).map((seg, i) => {
      const start = toMs(seg.startAt);
      const rawEnd = toMs(seg.endAt);
      const open = start && !rawEnd && includeOpen && (w?.status === "trabajando" || finished);
      const end = rawEnd || (open ? endLimit : null);
      const ms = start && end ? Math.max(0, end - start) : Math.max(0, Number(seg.activeMs) || 0);
      return {
        ...seg,
        index: i + 1,
        startAt: start || seg.startAt,
        startLabel: seg.startLabel || (start ? timeLabelFromMs(start) : "—"),
        endAt: end || null,
        endLabel: end ? timeLabelFromMs(end) : seg.endLabel || null,
        activeMs: ms
      };
    }).filter(seg => toMs(seg.startAt));

    const stops = (w?.stopLog || []).map((stop, i) => {
      const start = toMs(stop.at);
      const rawEnd = toMs(stop.resumedAt);
      const open = start && !rawEnd && includeOpen && (w?.status === "parado" || finished);
      const end = rawEnd || (open ? endLimit : null);
      const interruption = stop.excludedFromStoppedTime || /interrupci[oó]n|reapertura|cambio de parcela\/conjunto/i.test(stop.reason || "");
      const ms = interruption ? 0 : (start && end ? Math.max(0, end - start) : Math.max(0, Number(stop.stoppedMs) || 0));
      return {
        ...stop,
        index: i + 1,
        at: start || stop.at,
        timeLabel: stop.timeLabel || (start ? timeLabelFromMs(start) : "—"),
        resumedAt: end || null,
        resumedLabel: end ? timeLabelFromMs(end) : stop.resumedLabel || null,
        stoppedMs: ms
      };
    }).filter(stop => toMs(stop.at));

    let activeMs = segments.reduce((sum, seg) => sum + Math.max(0, Number(seg.activeMs) || 0), 0);
    let stoppedMs = stops.reduce((sum, stop) => sum + Math.max(0, Number(stop.stoppedMs) || 0), 0);
    if(!segments.length) activeMs = Math.max(0, Number(w?.activeMs) || 0);
    if(!stops.length) stoppedMs = Math.max(0, Number(w?.stoppedMs) || 0);
    const elapsedEnd = finished || (includeOpen ? endLimit : lastKnownWorkAt(w) || endLimit);
    const excludedGapMs = stops.filter(x=>x.excludedFromStoppedTime).reduce((sum,x)=>sum+Math.max(0,(toMs(x.resumedAt)||elapsedEnd)-(toMs(x.at)||elapsedEnd)),0);
    return {
      source: "logs",
      startedAt: started,
      finishedAt: finished,
      activeMs,
      stoppedMs,
      elapsedMs: started ? Math.max(0, elapsedEnd - started - excludedGapMs) : Math.max(0, activeMs + stoppedMs),
      segments,
      stops,
      currentActiveMs: w?.status === "trabajando" && segments.length ? Math.max(0, Number(segments.at(-1).activeMs) || 0) : 0,
      currentStoppedMs: w?.status === "parado" && stops.length ? Math.max(0, Number(stops.at(-1).stoppedMs) || 0) : 0
    };
  }

  function workTimeline(w, clock=Date.now(), options={}){
    const fromEvents = buildTimelineFromEvents(w, clock, options);
    if(fromEvents && ((w?.events || []).some(ev => eventKind(ev)))) return fromEvents;
    return buildTimelineFromLogs(w, clock, options);
  }

  function timelineActiveMs(w, clock){
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(tl && (tl.segments.length || tl.activeMs)) return Math.max(0, tl.activeMs);
    return Math.max(0, Number(w?.finalSnapshot?.activeMs) || Number(w?.activeMs) || 0);
  }

  function timelineStoppedMs(w, clock){
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(tl && (tl.stops.length || tl.stoppedMs)) return Math.max(0, tl.stoppedMs);
    return Math.max(0, Number(w?.finalSnapshot?.stoppedMs) || Number(w?.stoppedMs) || 0);
  }

  function inferFinishedAt(w){
    if(!w) return null;
    let t = toMs(w.finishedAt) || toMs(w.finalSnapshot?.finishedAt);
    if(t) return t;
    const fin = (w.events || []).slice().reverse().find(ev => String(ev.type || "").toLowerCase().includes("fin"));
    t = eventMs(fin);
    return t || null;
  }

  function closeOpenTimelineForFinal(w, endAt){
    if(!w) return w;
    ensureTimeline(w);
    const finishMs = toMs(endAt) || inferFinishedAt(w) || lastKnownWorkAt(w) || Date.now();
    (w.segments || []).forEach(seg => {
      const start = toMs(seg.startAt);
      if(start && !toMs(seg.endAt)){
        seg.endAt = finishMs;
        seg.endLabel = timeLabelFromMs(finishMs);
        seg.activeMs = Math.max(0, finishMs - start);
        seg.closeReason = seg.closeReason || "Fin";
      }
    });
    (w.stopLog || []).forEach(stop => {
      const start = toMs(stop.at);
      if(start && !toMs(stop.resumedAt)){
        stop.resumedAt = finishMs;
        stop.resumedLabel = timeLabelFromMs(finishMs);
        stop.stoppedMs = stop.excludedFromStoppedTime ? 0 : Math.max(0, finishMs - start);
      }
    });
    w.currentSegmentId = null;
    w.currentStopId = null;
    return w;
  }

  function buildFinalSnapshot(w){
    if(!w) return null;
    ensureTimeline(w);
    const started = toMs(w.startedAt) || eventMs(eventByName(w, "comienzo"));
    const finished = inferFinishedAt(w) || lastKnownWorkAt(w) || started || Date.now();
    closeOpenTimelineForFinal(w, finished);
    const tl = workTimeline(w, finished, {includeOpen:true});
    return {
      frozenAt: new Date().toISOString(),
      startedAt: started || w.startedAt || null,
      finishedAt: w.finishedAt || (finished ? finished : null),
      activeMs: Math.max(0, tl?.activeMs || 0),
      stoppedMs: Math.max(0, tl?.stoppedMs || 0),
      elapsedMs: Math.max(0, tl?.elapsedMs || ((started && finished) ? finished - started : 0)),
      distanceM: w.distanceM || 0,
      refills: w.refills || 0,
      stops: (tl?.stops || w.stopLog || []).filter(st=>!st.excludedFromStoppedTime && !st.technicalInterruption && !/interrupci[oó]n|reapertura/i.test(st.reason||"")).length || w.stops || 0,
      incidents: (w.incidents || []).length || 0,
      timeSource: tl?.source || "logs"
    };
  }

  function freezeFinalSnapshot(w){
    if(!w) return null;
    const finished = inferFinishedAt(w) || lastKnownWorkAt(w) || Date.now();
    w.finishedAt = toMs(w.finishedAt) || finished;
    w.status = "finalizado";
    closeOpenTimelineForFinal(w, w.finishedAt);
    w.finalSnapshot = buildFinalSnapshot(w);
    return w.finalSnapshot;
  }

  function ensureTimeline(w){
    if(!w) return w;
    if(!Array.isArray(w.segments)) w.segments = [];
    if(!Array.isArray(w.stopLog)) w.stopLog = [];
    const startedMs = toMs(w.startedAt);
    const finishedMs = toMs(w.finishedAt);
    if(startedMs && !w.segments.length && (w.activeMs || finishedMs)){
      const endAt = finishedMs || null;
      w.segments.push({
        id: "seg-legacy-1",
        index: 1,
        startAt: startedMs,
        startLabel: timeLabelFromMs(startedMs),
        endAt,
        endLabel: endAt ? timeLabelFromMs(endAt) : null,
        activeMs: w.activeMs || (endAt ? Math.max(0, endAt - startedMs) : 0),
        closeReason: endAt ? "Fin" : ""
      });
    }
    return w;
  }

  function openWorkSegment(now=Date.now()){
    if(!state.work) return null;
    ensureTimeline(state.work);
    const open = state.work.segments.find(s => !s.endAt);
    if(open){
      state.work.currentSegmentId = open.id;
      state.work.lastSegmentAt = open.startAt;
      return open;
    }
    const pruning = isPruningWork(state.work);
    const operator = state.work.activeOperator || state.work.day?.operator;
    const day = state.work.activeDay || state.work.day;
    const seg = {
      id: "seg-" + now,
      index: state.work.segments.length + 1,
      startAt: now,
      startLabel: timeLabelFromMs(now),
      endAt: null,
      endLabel: null,
      activeMs: 0,
      closeReason: "",
      ...(pruning
        ? {pruningOperator:pruningContext(state.work,now).operator}
        : {operator,jornada:{date:localDayIso(new Date(now)),operator,tractor:day?.tractor || "",sprayer:day?.sprayer || "",notes:day?.notes || ""}})
    };
    state.work.segments.push(seg);
    state.work.currentSegmentId = seg.id;
    state.work.lastSegmentAt = now;
    return seg;
  }

  function closeWorkSegment(now=Date.now(), reason="", work=state.work){
    if(!work) return null;
    ensureTimeline(work);
    const seg = work.segments.find(s => s.id === work.currentSegmentId && !s.endAt) || work.segments.find(s => !s.endAt);
    if(!seg) return null;
    seg.endAt = now;
    seg.endLabel = timeLabelFromMs(now);
    seg.activeMs = Math.max(0, now - (seg.startAt || now));
    seg.closeReason = reason;
    work.activeMs = (work.activeMs || 0) + seg.activeMs;
    work.currentSegmentId = null;
    return seg;
  }

  function currentSegmentMs(w, now=Date.now(), options={}){
    const clock = options.live ? liveClock(w, now) : reportClock(w, now);
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(w?.status === "parado") return Math.max(0, tl.currentStoppedMs || (tl.stops.at(-1)?.stoppedMs || 0));
    if(w?.status === "trabajando") return Math.max(0, tl.currentActiveMs || (tl.segments.at(-1)?.activeMs || 0));
    return Math.max(0, tl.segments.at(-1)?.activeMs || 0);
  }

  function activeElapsedMs(w, now=Date.now(), options={}){
    const clock = options.live ? liveClock(w, now) : reportClock(w, now);
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(tl && (tl.segments.length || tl.activeMs)) return Math.max(0, tl.activeMs);
    if(workIsCompleted(w) && w?.finalSnapshot && isFinite(Number(w.finalSnapshot.activeMs))){
      return Math.max(0, Number(w.finalSnapshot.activeMs));
    }
    return Math.max(0, Number(w?.activeMs) || 0);
  }

  function stoppedElapsedMs(w, now=Date.now(), options={}){
    const clock = options.live ? liveClock(w, now) : reportClock(w, now);
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(tl && (tl.stops.length || tl.stoppedMs)) return Math.max(0, tl.stoppedMs);
    if(workIsCompleted(w) && w?.finalSnapshot && isFinite(Number(w.finalSnapshot.stoppedMs))){
      return Math.max(0, Number(w.finalSnapshot.stoppedMs));
    }
    return Math.max(0, Number(w?.stoppedMs) || 0);
  }

  function markCurrentStopResumed(now=Date.now(), work=state.work){
    if(!work) return;
    ensureTimeline(work);
    const stop = work.stopLog.find(s => s.id === work.currentStopId && !s.resumedAt) || work.stopLog.slice().reverse().find(s => !s.resumedAt);
    if(stop){
      stop.resumedAt = now;
      stop.resumedLabel = timeLabelFromMs(now);
      stop.stoppedMs = stop.excludedFromStoppedTime ? 0 : Math.max(0, now - (stop.at || now));
    }
    work.currentStopId = null;
    return stop;
  }

  async function resolveEventPosition(work=state.work){
    if(isPruningWork(work)) return null;
    const previous = state.currentPos || state.gpsCalibration?.last || null;
    let p = freshPosition(state.currentPos) ? state.currentPos : null;
    if(!p){
      try{
        p = await getCurrentGpsPosition();
        if(state.work !== work) return null;
        state.currentPos = p;
        drawCurrentPosition(p);
      }catch(err){
        p = state.work === work && freshPosition(previous) ? previous : null;
      }
    }
    return p;
  }

  // Interrupciones: no computar como trabajo efectivo horas sin ejecución GPS.
  function closeInterruptedWork(w, at, reason="Interrupción del navegador"){
    if(!w || w.status !== "trabajando") return false;
    const last = Math.max(toMs(w.startedAt) || 0, toMs(at) || Date.now());
    ensureTimeline(w);
    const openSegment = (w.segments || []).find(seg => !seg.endAt);
    if(openSegment){
      const start = toMs(openSegment.startAt) || last;
      openSegment.endAt = Math.max(start, last);
      openSegment.endLabel = timeLabelFromMs(openSegment.endAt);
      openSegment.activeMs = Math.max(0, openSegment.endAt - start);
      openSegment.closeReason = reason;
      w.activeMs = (Number(w.activeMs) || 0) + openSegment.activeMs;
    }
    w.currentSegmentId = null;
    w.status = "parado";
    w.pausedAt = last;
    w.suspensionDetected = true;
    if(/interrupci[oó]n|reapertura|recuperaci[oó]n/i.test(reason))w.interruptionPending = {start:last, reason};
    w.events = w.events || [];
    const evId = `ev-interrupcion-${last}`;
    if(!w.events.some(ev => ev.id === evId)) w.events.push({
      id:evId, type:"Interrupción técnica", label:reason,
      notes:isPruningWork(w) ? "El intervalo sin registro se excluye del tiempo efectivo." : "Intervalo sin seguimiento GPS: no se cuenta como tiempo efectivo ni como parada de trabajo.",
      at:new Date(last).toISOString(), timeLabel:timeLabelFromMs(last),
      lat:null, lng:null, accuracy:null
    });
    w.stopLog = w.stopLog || [];
    const stopId = `stop-interrupcion-${last}`;
    if(!w.stopLog.some(stop => stop.id === stopId)) w.stopLog.push({id:stopId, eventId:evId,
      at:last, timeLabel:timeLabelFromMs(last), reason, resumedAt:null,
      resumedLabel:null, stoppedMs:0, excludedFromStoppedTime:true});
    w.currentStopId = stopId;
    return true;
  }

  function suspendCurrentWork(reason, at=Date.now()){
    if(!state.work || state.work.status !== "trabajando") return;
    if(isPruningWork(state.work)){
      const work = state.work;
      const cutoff = Math.min(state.pruningEditor?.finishAt ?? at,at);
      if(state.pruningEditor?.workId === work.id){
        state.pruningEditor.finishAt = cutoff;
        state.pruningEditor.context = pruningContext(work,cutoff);
      }
      closeInterruptedWork(work,cutoff,reason);
      work.pruningCheckpointAt = cutoff;
      persistActiveWork();
      updateWakeLock();
      if(document.querySelector("#screen-work.active")) prepareWorkScreenFromState();
      return;
    }
    closeInterruptedWork(state.work, state.finishingWorks.get(state.work.id) ?? at, reason);
    stopGpsWatch();
    updateWakeLock();
    persistActiveWork();
    if(document.querySelector("#screen-work.active")) prepareWorkScreenFromState();
  }

  function checkExecutionGap(now){
    if(state.work?.status === "trabajando" && state.lastHeartbeatAt && now - state.lastHeartbeatAt > 45000){
      suspendCurrentWork(isPruningWork(state.work) ? "Interrupción del reloj de poda" : "Interrupción de seguimiento GPS",state.lastHeartbeatAt);
    }
    if(state.work?.status === "trabajando" && !isPruningWork(state.work) && now-(state.work.lastGpsAt||state.work.startedAt||now)>45000 && !state.work.gpsGapOpen){state.work.gpsGapOpen=true;state.work.routePart=(state.work.routePart||0)+1;state.work.routeFormat=99;persistActiveWork();}
    state.lastHeartbeatAt = now;
  }

  function storageWarning(err){
    console.error('Error de almacenamiento',err);state.storageFailed=true;
    $('storageWarning99').hidden=false;
  }
  function saveActiveSnapshot(work){
    const previous=getActiveRecord(work.id);
    if(previous && (workIsCompleted(previous) && !workIsCompleted(work) || work.savedAt && previous.savedAt && toMs(work.savedAt)<toMs(previous.savedAt)))return false;
    work.savedAt=new Date().toISOString();
    const snap=clonePlain(work);
    if(snap.routeFormat===99)delete snap.routeSections;
    state.activeCache.set(work.id,snap);
    if(!state.activeReady){
      const ok=storage.set(LS.activeRecord+work.id,snap);if(!ok)storageWarning('Sin almacenamiento local');return ok;
    }
    state.activeQueue=state.activeQueue.catch(()=>{}).then(async()=>{
      try{await PBGPS99.active.put(snap); const local=storage.get(LS.activeRecord+snap.id);if(local&&compareWorkSnapshots(local,snap)<=0)storage.remove(LS.activeRecord+snap.id);}
      catch(err){storageWarning(err);storage.set(LS.activeRecord+snap.id,snap);throw err;}
    });
    // Evita rechazos sin gestionar; las acciones críticas esperan la misma cola.
    state.activeQueue.catch(()=>{});
    return true;
  }
  async function flushActive(){try{await state.activeQueue;return state.activeReady || !!state.work&&!!storage.get(LS.activeRecord+state.work.id);}catch{return false;}}
  async function initActiveJournal(){
    try{const rows=await PBGPS99.active.getAll(); for(const w of rows)if(isWorkRecord(w))state.activeCache.set(w.id,w);else storageWarning('Ficha activa inválida conservada');
      state.activeReady=true;
      for(const w of getActiveRecords()) {await PBGPS99.active.put(w);state.activeCache.set(w.id,w);const local=storage.get(LS.activeRecord+w.id);if(local&&compareWorkSnapshots(local,w)<=0)storage.remove(LS.activeRecord+w.id);}
    }catch(err){storageWarning(err);}
  }

  function persistActiveWork(){
    if(!state.work || workIsCompleted(state.work)) return true;
    const ok = saveActiveSnapshot(state.work);
    if(!ok && Date.now() - state.lastStorageWarningAt > 60000){
      state.lastStorageWarningAt = Date.now();
      toast("ATENCIÓN: no se ha podido guardar el trabajo activo. Libera espacio del navegador y exporta una copia de seguridad desde el historial. No cierres la aplicación sin asegurar el trabajo.");
    }
    return ok;
  }

  function savePruningCheckpoint(at){
    const work = state.work;
    const previous = work.pruningCheckpointAt;
    work.pruningCheckpointAt = at;
    if(!persistActiveWork()){
      work.pruningCheckpointAt = previous;
      return false;
    }
    return true;
  }

  async function beginWork(){
    const work = state.work;
    if(!work || work.status !== "preparado" || state.finishingWorks.has(work.id) || state.importingArchive) return;
    const btn = $("beginWorkBtn");
    btn.disabled = true;
    const previousText = btn.querySelector("small")?.textContent;
    if(btn.querySelector("small") && !isPruningWork(state.work)) btn.querySelector("small").textContent = "Obteniendo GPS inicial...";
    try{
      startGpsWatch();
      const now = Date.now();
      const p = await resolveEventPosition(work);
      if(state.work !== work || work.status !== "preparado" || state.finishingWorks.has(work.id)) return;
      state.work.status = "trabajando";
      state.work.startedAt = now;
      state.lastHeartbeatAt=Date.now();
      state.work.lastGpsAt=now;
      state.work.lastActiveTickAt=now;
      state.work.lastSegmentAt = now;
      if(isPruningWork(work)){
        work.pruningCheckpointAt = now;
        state.lastHeartbeatAt = now;
      }
      state.work.nextWindPromptAt = shouldTrackWindForWork(state.work) ? now+WIND_INTERVAL_MS : null;
      ensureTimeline(state.work);
      openWorkSegment(now);
      addEvent("Comienzo", "Punto inicial", "Inicio del trabajo", p&&classifyPoint(p,null)==="valido"?p:null, now);
      if(p){
        state.currentPos = p;
        appendGpsPointToWork(p, true);
        drawCurrentPosition(p);
      }
      $("beginWorkBtn").classList.add("hidden");
      $("stopWorkBtn").classList.remove("hidden");
      $("continueWorkBtn").classList.add("hidden");
      setWorkStateUi("Trabajando");
      state.trackingFollow = true;
      updateRouteLayers();
      updateLiveStats();
      persistActiveWork();
      if(!isPruningWork(state.work)) centerWorkMapOnTractor(false);
      updateWindControls();
      if(shouldTrackWindForWork(work)) recordAutomaticWind("inicio",{},work);
      if(!state.tickerStarted){
        state.tickerStarted = true;
        tick();
      }
    } finally {
      btn.disabled = false;
      if(btn.querySelector("small") && previousText) btn.querySelector("small").textContent = previousText;
    }
  }

  function startGpsWatch(){
    const work = state.work;
    if(isPruningWork(work)) return;
    if(!navigator.geolocation){
      toast("GPS no disponible en este navegador.");
      return;
    }
    if(state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = navigator.geolocation.watchPosition(pos=>{
      if(state.work === work) onPosition(pos);
    }, onGpsError, {
      enableHighAccuracy: true, maximumAge: 0, timeout: 10000
    });
  }
  function stopGpsWatch(){
    if(state.watchId !== null) navigator.geolocation.clearWatch(state.watchId);
    state.watchId = null;
  }

  async function centerWorkMapOnTractor(forceFresh=false){
    const map = state.maps.work;
    if(!map) return;
    let p = state.currentPos;
    if(forceFresh || !freshPosition(p)){
      try{
        p = await getCurrentGpsPosition();
        state.currentPos = p;
        drawCurrentPosition(p);
      }catch(err){
        return;
      }
    }
    if(p && isFinite(p.lat) && isFinite(p.lng)){
      map.setView([p.lat, p.lng], Math.max(map.getZoom() || 0, 19), { animate:true });
    }
  }

  function formatWind(kmh){
    if(kmh === null || kmh === undefined || !isFinite(kmh)) return "—";
    const n = Number(kmh);
    return `${n.toFixed(n >= 10 ? 0 : 1).replace(".", ",")} km/h`;
  }

  function normalizePlainText(value){
    return String(value || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  }

  function isPhytosanitaryWorkType(type){
    const t = normalizePlainText(type);
    return t.includes("fitosanit");
  }

  function isPruningWork(w){
    return normalizePlainText(w?.type) === "poda";
  }

  function isMapCoordinate(point){
    return Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1]) &&
      Math.abs(point[0])<=180 && Math.abs(point[1])<=90;
  }

  function pruningSegments(w){
    if(!Array.isArray(w?.pruningSegments)) return [];
    return w.pruningSegments.filter(segment=>{
      const points = segment?.geometry?.coordinates;
      return segment?.type==="Feature" && segment.geometry?.type==="LineString" &&
        Array.isArray(points) && points.length>=2 && points.every(isMapCoordinate) &&
        points.some(point=>!sameMapPoint(point,points[0]));
    });
  }

  function pruningZones(w){
    if(!Array.isArray(w?.pruningZones)) return [];
    return w.pruningZones.filter(zone=>{
      const ring = zone?.geometry?.coordinates?.[0];
      return zone?.type==="Feature" && zone.geometry?.type==="Polygon" && Array.isArray(ring) && ring.length>=4 &&
        ring.every(isMapCoordinate) && sameMapPoint(ring[0],ring.at(-1));
    });
  }

  function pruningContext(work,at){
    const date = localDayIso(new Date(at));
    const operator = normalizeListValue(work.activeOperator || work.day?.operator) || "Operario sin identificar";
    return {date,operator};
  }

  function pruningHistoryEntries(){
    return [...mergeWorkSnapshots(getHistoryEntries(),getActiveRecords(),[state.work]).values()].filter(isPruningWork);
  }

  function workOperators(work){
    if(work.isTreatmentGroup) return [...new Set((work.partWorks || []).flatMap(workOperators))];
    const names = [work.day?.operator,work.pruningClosure?.operator];
    for(const segment of (work.segments || [])) names.push(segment.pruningOperator || segment.operator);
    for(const segment of pruningSegments(work)) names.push(segment.properties?.operator);
    for(const event of (work.events || [])) names.push(event.operator);
    return [...new Set(names.filter(name=>typeof name==="string" && name.trim()))];
  }

  function pruningSummary(w){
    const segments = pruningSegments(w).length;
    const zones = pruningZones(w).length;
    const lines = `${segments} ${segments===1 ? "tramo" : "tramos"}`;
    return zones ? `${lines} · ${zones} ${zones===1 ? "superficie anterior" : "superficies anteriores"}` : lines;
  }

  function shouldTrackWindForWork(w){
    return isPhytosanitaryWorkType(w?.type || state.workType);
  }

  function windDirectionText(deg){
    if(deg === null || deg === undefined || deg === "") return "—";
    const n = Number(deg);
    if(!Number.isFinite(n)) return "—";
    const normalized = ((n % 360) + 360) % 360;
    const dirs = ["N","NNE","NE","ENE","E","ESE","SE","SSE","S","SSO","SO","OSO","O","ONO","NO","NNO"];
    const idx = Math.round(normalized / 22.5) % 16;
    return `${dirs[idx]} (${Math.round(normalized)}°)`;
  }

  function formatWindReading(reading){
    if(!reading) return "—";
    if(reading.status === "error"){
      return "Sin dato automático";
    }
    const parts = [formatWind(reading.kmh)];
    if(reading.directionDeg !== null && reading.directionDeg !== undefined && Number.isFinite(Number(reading.directionDeg))) parts.push(windDirectionText(reading.directionDeg));
    if(reading.gustKmh !== null && reading.gustKmh !== undefined && Number.isFinite(Number(reading.gustKmh))) parts.push(`racha ${formatWind(reading.gustKmh)}`);
    return parts.filter(Boolean).join(" · ");
  }

  function windStats(readings){
    const validReadings = (readings || []).filter(r => r && r.status === "ok" && r.kmh !== null && r.kmh !== undefined && r.kmh !== "" && Number.isFinite(Number(r.kmh)) && Number(r.kmh) >= 0);
    const arr = validReadings.map(r => Number(r.kmh));
    if(!arr.length) return { latest:null, avg:null, max:null, count:0, failed:(readings || []).filter(r => r.status === "error").length, latestReading:null };
    return {
      latest: arr[arr.length-1],
      avg: arr.reduce((a,b)=>a+b,0)/arr.length,
      max: Math.max(...arr),
      count: arr.length,
      failed: (readings || []).filter(r => r.status === "error").length,
      latestReading: validReadings[validReadings.length - 1] || null
    };
  }

  function updateWindControls(){
    const btn = $("windReadingBtn");
    if(!btn) return;
    const active = shouldTrackWindForWork(state.work);
    btn.classList.toggle("hidden", !active);
    const small = btn.querySelector("small");
    if(small) small.textContent = active ? "Viento estimado" : "Viento";
    btn.title = active ? "Actualizar ahora el viento automáticamente" : "Viento no aplicable a este tipo de trabajo";
    btn.disabled = !active;
  }

  function updateWindUi(){
    const el = $("windSpeedValue");
    if(!el) return;
    updateWindControls();
    if(!shouldTrackWindForWork(state.work)){
      el.classList.remove("wind-green", "wind-amber", "wind-red");
      el.textContent = "No aplica";
      return;
    }
    const readings = state.work?.windReadings || [];
    const stats = windStats(readings);
    const last = readings[readings.length - 1] || null;
    const windLevel = stats.latestReading ? (stats.latest > 9 ? "wind-red" : stats.latest > 4.5 ? "wind-amber" : "wind-green") : "";
    el.classList.remove("wind-green", "wind-amber", "wind-red");
    if(windLevel) el.classList.add(windLevel);
    if(last?.status === "error" && !stats.latestReading){
      el.textContent = "Sin dato";
      return;
    }
    if(stats.latestReading){
      const dir = stats.latestReading.directionDeg !== null && stats.latestReading.directionDeg !== undefined && Number.isFinite(Number(stats.latestReading.directionDeg)) ? ` · ${windDirectionText(stats.latestReading.directionDeg).split(" ")[0]}` : "";
      const stale=last?.status!=="ok" || Date.now()-toMs(stats.latestReading.at)>WIND_INTERVAL_MS+60000;
      if(stale)el.classList.remove("wind-green","wind-red");
      if(stale)el.classList.add("wind-amber");
      el.textContent = `${formatWind(stats.latestReading.kmh)}${dir} · ${stats.latestReading.timeLabel||"—"} · ${stale?"Sin actualizar":"Estimación"}`;
    } else {
      el.textContent = "Pendiente";
    }
  }

  function windCoordinatesForWork(w){
    const pairs = featureCoordinatePairs(w?.parcelFeature || resolveWorkParcel(w));
    if(!pairs.length)return null;
    const lat=pairs.reduce((sum,p)=>sum+Number(p.lat),0)/pairs.length;
    const lng=pairs.reduce((sum,p)=>sum+Number(p.lng),0)/pairs.length;
    return isValidRoutePoint({lat,lng})?{lat,lng,coordinateSource:"Centro aproximado de la parcela"}:null;
  }

  function buildWindApiUrl(coords){
    const params = new URLSearchParams({
      latitude: coords.lat.toFixed(6),
      longitude: coords.lng.toFixed(6),
      current: "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
      wind_speed_unit: "kmh",
      timezone: "auto"
    });
    return `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
  }

  function pushWindReading(reading,work){
    if(workIsCompleted(work)) return;
    work.windReadings = work.windReadings || [];
    work.windReadings.push(reading);
    work.nextWindPromptAt = Date.now() + (reading.status=== "error" ? 120000 : WIND_INTERVAL_MS);
    if(state.work !== work) return;
    updateWindUi();
    if(state.maps.work) drawWindArrows(state.maps.work, work.windReadings, "workWindArrows");
    persistActiveWork();
  }

  async function recordAutomaticWind(reason="periodico", options={}, work=state.work){
    if(!work || workIsCompleted(work) || !shouldTrackWindForWork(work) || state.windRequests.has(work)) return null;
    const now = Date.now();
    const previous=(work.windReadings||[]).at(-1);
    const minimum=previous?.status==="error"?120000:WIND_INTERVAL_MS;
    if(previous && now-toMs(previous.at)<minimum){if(options.notify)toast("Última consulta todavía vigente.");return previous;}
    state.windRequests.add(work);
    work.nextWindPromptAt = now + WIND_INTERVAL_MS;
    let timeout;
    try{
      const coords = windCoordinatesForWork(work);
      if(!coords){
        const reading = {
          at: new Date(now).toISOString(),
          timeLabel: timeLabelFromMs(now),
          kmh: null,
          directionDeg: null,
          directionText: "—",
          gustKmh: null,
          automatic: true,
          autoPrompt: true,
          source: WIND_SOURCE_NAME,
          sourceDetail: WIND_SOURCE_DETAIL,
          status: "error",
          error: "Sin coordenadas GPS o de parcela suficientes para consultar viento.",
          reason
        };
        pushWindReading(reading,work);
        return reading;
      }

      const controller = window.AbortController ? new AbortController() : null;
      timeout = controller ? setTimeout(() => controller.abort(), WIND_FETCH_TIMEOUT_MS) : null;
      const url = buildWindApiUrl(coords);
      const response = await fetch(url, {
        method: "GET",
        cache: "no-store",
        signal: controller ? controller.signal : undefined
      });
      if(!response.ok) throw new Error(`Respuesta meteorológica ${response.status}`);
      const data = await response.json();
      const current = data.current || data.current_weather || {};
      const rawKmh = current.wind_speed_10m ?? current.windspeed;
      const rawDirection = current.wind_direction_10m ?? current.winddirection;
      const rawGust = current.wind_gusts_10m;
      const kmh = rawKmh === null || rawKmh === undefined ? NaN : Number(rawKmh);
      const directionDeg = rawDirection === null || rawDirection === undefined ? NaN : Number(rawDirection);
      const gustKmh = rawGust === null || rawGust === undefined ? NaN : Number(rawGust);
      if(!Number.isFinite(kmh) || kmh < 0) throw new Error("La respuesta no incluye velocidad de viento válida.");

      const reading = {
        at: new Date(now).toISOString(),
        timeLabel: timeLabelFromMs(now),
        weatherTime: current.time || null,
        kmh,
        directionDeg: isFinite(directionDeg) ? directionDeg : null,
        directionText: windDirectionText(directionDeg),
        gustKmh: isFinite(gustKmh) ? gustKmh : null,
        automatic: true,
        autoPrompt: true,
        source: WIND_SOURCE_NAME,
        sourceDetail: WIND_SOURCE_DETAIL,
        provider: "Open-Meteo",
        status: "ok",
        reason,
        lat: coords.lat,
        lng: coords.lng,
        coordinateSource: coords.coordinateSource,
        modelled: true
      };
      pushWindReading(reading,work);
      if(options.notify && state.work === work) toast(`Viento actualizado: ${formatWindReading(reading)}`);
      return reading;
    }catch(err){
      const reading = {
        at: new Date(now).toISOString(),
        timeLabel: timeLabelFromMs(now),
        kmh: null,
        directionDeg: null,
        directionText: "—",
        gustKmh: null,
        automatic: true,
        autoPrompt: true,
        source: WIND_SOURCE_NAME,
        sourceDetail: WIND_SOURCE_DETAIL,
        provider: "Open-Meteo",
        status: "error",
        error: err?.name === "AbortError" ? "Tiempo de espera agotado al consultar la fuente meteorológica." : (err?.message || "No se pudo consultar la fuente meteorológica."),
        reason
      };
      pushWindReading(reading,work);
      if(options.notify && state.work === work) toast(`No se pudo actualizar el viento: ${reading.error}`);
      return reading;
    }finally{
      if(timeout != null) clearTimeout(timeout);
      state.windRequests.delete(work);
    }
  }

  function checkWindPrompt(){
    if(!state.work || state.work.status !== "trabajando" || !shouldTrackWindForWork(state.work)) return;
    if(!state.work.nextWindPromptAt) state.work.nextWindPromptAt = Date.now();
    if(Date.now() >= state.work.nextWindPromptAt) recordAutomaticWind("periodico");
  }

  function onGpsError(err){
    $("liveAccuracy").textContent = "Error";
  }

  function classifyPoint(p, prev){
    if(!isValidRoutePoint(p)||!Number.isFinite(p.accuracy)||p.accuracy<0||!Number.isFinite(p.time)||Math.abs(Date.now()-p.time)>30000)return "descartado";
    const acc = p.accuracy ?? Infinity;
    if(acc > 25) return "descartado";
    if(acc > 15) return "dudoso";
    if(prev){
      if(p.time<=prev.time)return "descartado";
      const dt = Math.max(1, (p.time - prev.time)/1000);
      const vKmh = haversine(prev,p)/dt*3.6;
      if(vKmh > 18) return "descartado";
      if(vKmh > 10) return "dudoso";
    }
    return "valido";
  }

  function liveSpeedKmhFromPosition(p){
    const values = [];
    if(p.speed !== null && p.speed !== undefined && isFinite(p.speed) && p.speed > 0.15) values.push(p.speed * 3.6);
    const prev = state.work?.pointsClean?.at(-1) || state.work?.pointsOriginal?.at(-1) || null;
    if(prev && p.time && prev.time && p.time > prev.time){
      const dt = (p.time - prev.time) / 1000;
      const derived = haversine(prev, p) / Math.max(1, dt) * 3.6;
      if(dt >= 2 && dt <= 30 && isFinite(derived) && derived <= 18) values.push(derived);
    }
    if(!values.length && p.speed !== null && p.speed !== undefined && isFinite(p.speed) && p.speed >= 0) values.push(p.speed * 3.6);
    const raw = values.length ? values.reduce((a,b)=>a+b,0) / values.length : 0;
    state.liveSpeedKmh = state.liveSpeedKmh === null || !isFinite(state.liveSpeedKmh) ? raw : (state.liveSpeedKmh * 0.65 + raw * 0.35);
    return Math.max(0, state.liveSpeedKmh);
  }

  function ensureStartEventHasPosition(p){
    if(!state.work || !p) return;
    const ev = (state.work.events || []).find(e => e.type === "Comienzo");
    if(ev && !isValidRoutePoint(ev) && (p.routePart==null||p.routePart===1)){
      ev.lat = p.lat;
      ev.lng = p.lng;
      ev.accuracy = p.accuracy || null;
    }
  }

  function appendGpsPointToWork(p, force=false){
    if(!state.work || !p) return null;
    ensureTimeline(state.work);
    const w=state.work;
    const last=w.pointsClean.at(-1);
    if(w.routeFormat!==99){w.routeFormat=99;w.routePart=1;}
    if(last && last.routePart===w.routePart && p.time-last.time>45000){w.routePart++;w.gpsGapOpen=true;}
    p={...p,routePart:w.routePart};
    const prevClean = last?.routePart===p.routePart ? last:null;
    const cls = classifyPoint(p, prevClean);
    state.work.pointsOriginal.push({...p, quality: cls});
    if(cls==="valido"){state.work.lastGpsAt=p.time;state.work.gpsGapOpen=false;}
    else if(last && !w.gpsGapOpen){w.gpsGapOpen=true;if(last.routePart===w.routePart)w.routePart++;}
    const st = state.work.gpsStats;
    if(Number.isFinite(p.accuracy)){st.best = Math.min(st.best, p.accuracy);
    st.worst = Math.max(st.worst, p.accuracy);
    st.sum += p.accuracy; st.count += 1;}
    if(cls === "dudoso") st.doubtful += 1;
    if(cls === "descartado") st.discarded += 1;

    if(cls === "valido"){
      if(prevClean){
        const d = haversine(prevClean, p);
        if(force || d >= 1.5){
          if(d >= 1.5) state.work.distanceM += d;
          state.work.pointsClean.push({...p, quality: cls});
        }
      } else {
        state.work.pointsClean.push({...p, quality: cls});
      }
      ensureStartEventHasPosition(p);
    }
    return cls;
  }

  function onPosition(pos){
    if(isPruningWork(state.work) || state.finishingWorks.has(state.work?.id)) return;
    state.currentPos = {
      lat: pos.coords.latitude,
      lng: pos.coords.longitude,
      accuracy: pos.coords.accuracy,
      speed: pos.coords.speed,
      time: pos.timestamp,
      device: navigator.userAgent
    };
    const p = state.currentPos;
    $("liveAccuracy").textContent = formatMeters(p.accuracy);
    const spd = liveSpeedKmhFromPosition(p);
    $("liveSpeed").textContent = spd.toFixed(1).replace(".", ",");

    if(!isValidRoutePoint(p))return;
    if(!state.work || state.work.status !== "trabajando") {
      drawCurrentPosition(p);
      return;
    }

    appendGpsPointToWork(p);
    if(!state.lastRouteDraw||Date.now()-state.lastRouteDraw>=1000){state.lastRouteDraw=Date.now();updateRouteLayers();}
    updateLiveStats();
    persistActiveWork();
  }

  function drawCurrentPosition(p){
    if(!state.maps.work || !p) return;
    if(state.layers.workCurrent) state.layers.workCurrent.remove();
    state.layers.workCurrent = L.circleMarker([p.lat,p.lng], {
      radius: 8, color:"#fff", weight:3, fillColor:"#376a99", fillOpacity:1
    }).addTo(state.maps.work);
  }

  function windAlertLevel(kmh){
    const v = Number(kmh);
    if(!Number.isFinite(v) || kmh === null || kmh === undefined) return "nodata";
    return v > 9 ? "red" : v > 4.5 ? "amber" : "green";
  }

  function drawWindArrows(map, readings, key="windArrows"){
    if(state.layers[key]){try{state.layers[key].remove();}catch(err){} state.layers[key]=null;}
    if(!map || !window.L) return;
    const group=L.layerGroup().addTo(map);
    (readings || []).filter(r => r?.status === "ok" && isValidRoutePoint(r) && r.directionDeg !== null && r.directionDeg !== undefined && Number.isFinite(Number(r.directionDeg))).forEach(r=>{
      const direction = ((Number(r.directionDeg)+180)%360+360)%360;
      const color={green:"#2e8b4c", amber:"#ba8a19", red:"#b83e35"}[windAlertLevel(r.kmh)]||"#777";
      const html=`<span class="pbgps-wind-arrow" style="color:${color};transform:rotate(${direction}deg)">↑</span>`;
      L.marker([Number(r.lat),Number(r.lng)],{icon:L.divIcon({html,className:"pbgps-wind-pin",iconSize:[30,30],iconAnchor:[15,15]})})
        .bindTooltip(escapeHtml(`Viento modelizado ${formatWind(r.kmh)} · dirección desde ${windDirectionText(r.directionDeg)} · ${r.timeLabel || ""}`),{permanent:false})
        .addTo(group);
    });
    state.layers[key]=group;
  }

  function updateRouteLayers(){
    const map = state.maps.work;
    if(!map || !state.work) return;
    if(state.layers.workRoute) state.layers.workRoute.remove();
    const pts = PBGPS99.splitRoute(state.work.pointsClean).filter(a=>a.length>1).map(a=>a.map(p=>[p.lat,p.lng]));
    if(pts.length){
      state.layers.workRoute = L.polyline(pts, { color:"#1f7ed0", weight:5, opacity:.95 }).addTo(map);
    }
    if(!isPruningWork(state.work)) drawCurrentPosition(state.currentPos);
    if(!isPruningWork(state.work) && state.trackingFollow && state.currentPos && state.work?.status === "trabajando"){
      map.setView([state.currentPos.lat, state.currentPos.lng], Math.max(map.getZoom() || 0, 19));
    }
    drawEventMarkers(map);
    drawWindArrows(map, state.work?.windReadings || [], "workWindArrows");
  }

  function drawEventMarkers(map){
    if(state.layers.workEvents) state.layers.workEvents.remove();
    state.layers.workEvents = L.layerGroup().addTo(map);
    (state.work?.events || []).forEach(ev => {
      if(!isValidRoutePoint(ev)) return;
      const color = ev.type === "Comienzo" ? "#2f7d44" : ev.type.includes("Fin") ? "#a8483a" : "#c47b32";
      L.circleMarker([ev.lat, ev.lng], { radius:9, color:"#fff", weight:3, fillColor:color, fillOpacity:1 })
        .bindTooltip(escapeHtml(ev.label), { permanent:false })
        .addTo(state.layers.workEvents);
    });
    (state.work?.incidents || []).forEach(inc => {
      if(!isValidRoutePoint(inc)) return;
      const color = getIncidentColor(inc.type);
      L.circleMarker([inc.lat, inc.lng], { radius:8, color:"#fff", weight:2, fillColor:color, fillOpacity:1 })
        .bindTooltip(escapeHtml(inc.type), { permanent:false })
        .addTo(state.layers.workEvents);
    });
  }

  function addEvent(type, label, notes="", position=null, atMs=Date.now(), work=state.work){
    if(!work) return null;
    const p = position;
    const ev = {
      id: "ev-" + atMs + "-" + Math.random().toString(16).slice(2),
      at: new Date(atMs).toISOString(),
      timeLabel: timeLabelFromMs(atMs),
      type, label, notes,
      ...(work.activeOperator ? {operator:work.activeOperator} : {}),
      lat: p && classifyPoint(p,null)==="valido" ? Number(p.lat) : null,
      lng: p && classifyPoint(p,null)==="valido" ? Number(p.lng) : null,
      accuracy: p?.accuracy != null && Number.isFinite(Number(p.accuracy)) ? Number(p.accuracy) : null
    };
    (work.events ||= []).push(ev);
    work.lastEventAt = atMs;
    return ev;
  }

  function openStopModal(){
    const pruning = isPruningWork(state.work);
    qsa("[data-stop-reason]").forEach(button=>{
      button.classList.toggle("hidden", button.classList.contains("v982-pruning-only") !== pruning);
    });
    $("stopModal").classList.remove("hidden");
  }
  function closeStopModal(){ $("stopModal").classList.add("hidden"); }

  async function handleStop(reason){
    closeStopModal();
    const work = state.work;
    if(!work || work.status !== "trabajando" || state.finishingWorks.has(work.id)) return;
    if(reason === "Marcar tramos podados" && isPruningWork(work)){
      openPruningEditor("screen-work");
      return;
    }
    if(reason === "Fin de tratamiento de la parcela"){
      await finishWork(work,"Parcela finalizada");
      return;
    }

    const now = Date.now();
    const p = await resolveEventPosition(work);
    if(state.work !== work || work.status !== "trabajando" || state.finishingWorks.has(work.id)) return;

    state.work.stops = (state.work.stops || 0) + 1;
    if(reason === "Recarga cisterna") state.work.refills = (state.work.refills || 0) + 1;
    const n = reason === "Recarga cisterna" ? state.work.refills : state.work.stops;
    closeWorkSegment(now, reason);
    const ev = addEvent("Parada", `${reason}${reason === "Recarga cisterna" ? " " + n : ""}`, "Punto de continuidad", p, now);
    ensureTimeline(state.work);
    const stop = {
      id: "stop-" + now,
      eventId: ev?.id || null,
      at: now,
      timeLabel: timeLabelFromMs(now),
      reason,
      refillNumber: reason === "Recarga cisterna" ? state.work.refills : null,
      resumedAt: null,
      resumedLabel: null,
      stoppedMs: 0
    };
    state.work.stopLog.push(stop);
    state.work.currentStopId = stop.id;
    state.work.status = "parado";
    state.work.pausedAt = now;
    stopGpsWatch();

    $("stopWorkBtn").classList.add("hidden");
    $("continueWorkBtn").classList.remove("hidden");
    setWorkStateUi("Parado");
    updatePruningWorkControls();
    $("refillCount").textContent = String(state.work.refills);
    updateLiveStats();
    persistActiveWork();
    upsertPendingWorkInHistory();
  }

  function resolveInterruption(work,end){
    const gap=work.interruptionPending;if(!gap)return true;
    const duration=Math.max(0,end-gap.start);const minutes=duration/60000;
    const answer=prompt(`Interrupción técnica de ${minutes.toFixed(1)} min. Introduce 0 si no trabajaste, T si trabajaste todo el intervalo, o los minutos trabajados. Cancelar: queda pendiente de confirmar.`,'');
    if(answer===null)return false;
    const active=answer.trim().toUpperCase()==='T'?duration:Number(answer.replace(',','.'))*60000;
    if(!answer.trim()||!Number.isFinite(active)||active<0||active>duration){toast('Tiempo no válido.');return false;}
    const ev=(work.events||[]).find(e=>e.id===`ev-interrupcion-${gap.start}`);
    if(ev){ev.technicalWorkedMs=active;ev.technicalDurationMs=duration;ev.notes=`Interrupción técnica: ${fmtTime(active)} trabajados sin GPS; ${fmtTime(duration-active)} de pausa.`;}
    (work.technicalInterruptions ||= []).push({...gap,end,workedMs:active});delete work.interruptionPending;return true;
  }
  async function continueWork(){
    const work = state.work;
    if(!work || work.status !== "parado" || state.finishingWorks.has(work.id) || state.importingArchive) return;
    const now = Date.now();
    if(!resolveInterruption(work,now))return;
    persistActiveWork();
    startGpsWatch();
    const p = await resolveEventPosition(work);
    if(state.work !== work || work.status !== "parado" || state.finishingWorks.has(work.id)) return;
    const previousStop = markCurrentStopResumed(now);
    if(state.work.pausedAt && !(isPruningWork(state.work) && previousStop?.excludedFromStoppedTime)){
      state.work.stoppedMs = (state.work.stoppedMs || 0) + Math.max(0, now - state.work.pausedAt);
    }
    work.routePart=(work.routePart||0)+1;work.routeFormat=99;
    addEvent("Continuar", "Reanudación", "Continúa el trabajo", p, now);
    state.work.status = "trabajando";
    state.work.pausedAt = null;
    state.lastHeartbeatAt=Date.now();
    work.lastGpsAt=Date.now();
    work.lastActiveTickAt=now;work.gpsGapOpen=false;
    if(isPruningWork(work)){
      work.pruningCheckpointAt = now;
      state.lastHeartbeatAt = now;
    }
    openWorkSegment(now);
    $("stopWorkBtn").classList.remove("hidden");
    $("continueWorkBtn").classList.add("hidden");
    setWorkStateUi("Trabajando");
    updatePruningWorkControls();
    updateLiveStats();
    persistActiveWork();
    upsertPendingWorkInHistory();
  }

  function updatePruningWorkControls(){
    const pruning = isPruningWork(state.work);
    $("screen-work").classList.toggle("v982-pruning-work", pruning);
    $("beginWorkBtn").querySelector("strong").textContent = pruning ? "Comenzar poda" : "Comienzo";
    $("stopWorkBtn").querySelector("strong").textContent = pruning ? "Pausa o avance de poda" : "Parada";
    $("continueWorkBtn").querySelector("strong").textContent = pruning ? "Retomar poda" : "Continuar";
    $("stopWorkBtn").querySelector("small").textContent = pruning ? "Pausar o marcar tramos podados" : "Detener y registrar motivo";
    $("finishPausedPruning").classList.toggle("hidden", !pruning || state.work.status !== "parado");
  }

  function openPruningEditor(returnTo){
    const work = state.work;
    if(!isPruningWork(work) || workIsCompleted(work)) return;
    const parcel = work.parcelFeature || resolveWorkParcel(work);
    if(!parcel) return toast("Carga las capas de la parcela para poder marcar los tramos de poda.");
    const finishAt = Date.now();
    const context = pruningContext(work,finishAt);
    if(work.status==="trabajando"){
      suspendCurrentWork("Marcado de tramos de poda",finishAt);
      if(work.status === "trabajando") return;
    }
    state.pruningEditor = {workId:work.id, parcel, finishAt, returnTo, context, start:null, selecting:false, selected:null, editingIndex:null};
    $("pruningParcelLabel").textContent = `${work.parcel} · ${context.operator}`;
    show("screen-pruning-zones");
    updatePruningEditor();
  }

  function stopPruningLocation(){
    const location = state.pruningLocation;
    if(!location) return;
    state.pruningLocation = null;
    if(location.watchId != null) navigator.geolocation.clearWatch(location.watchId);
    location.marker?.remove();
    location.status.classList.add("hidden");
    location.center.disabled = false;
  }

  function startPruningLocation(){
    if(document.hidden || !isPruningWork(state.work) || workIsCompleted(state.work)) return;
    const editing = !!state.pruningEditor && $("screen-pruning-zones").classList.contains("active");
    if(!editing && !$("screen-work").classList.contains("active")) return;
    const map = state.maps[editing ? "pruning" : "work"];
    if(!map || state.pruningLocation?.map === map) return;
    stopPruningLocation();
    const status = $(editing ? "pruningEditorLocationStatus" : "pruningWorkLocationStatus");
    const center = $(editing ? "centerPruningLocation" : "centerTractor");
    const location = {map,status,center,watchId:null,marker:null};
    state.pruningLocation = location;
    center.disabled = true;
    status.textContent = "Buscando tu posición…";
    status.classList.remove("hidden");

    const unavailable = error=>{
      if(state.pruningLocation !== location) return;
      location.marker?.remove();
      location.marker = null;
      center.disabled = true;
      status.textContent = error?.code === 1 ? "Permite la ubicación para ver tu posición." : "Posición GPS no disponible.";
    };
    if(!navigator.geolocation) return unavailable();
    try{
      // Referencia visual de poda. Las coordenadas viven únicamente en el marcador del mapa.
      location.watchId = navigator.geolocation.watchPosition(({coords})=>{
        if(state.pruningLocation !== location) return;
        if(!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return unavailable();
        const point = [coords.latitude,coords.longitude];
        if(location.marker) location.marker.setLatLng(point);
        else{
          const pane = map.getPane("pruningLocation") || map.createPane("pruningLocation");
          pane.style.zIndex = "610";
          pane.style.pointerEvents = "none";
          location.marker = L.circleMarker(point,{
            pane:"pruningLocation",radius:8,color:"#fff",weight:3,fillColor:"#087cf0",fillOpacity:1,interactive:false
          }).addTo(map);
        }
        center.disabled = false;
        status.textContent = Number.isFinite(coords.accuracy)
          ? `Tu posición · ±${Math.ceil(coords.accuracy)} m` : "Tu posición";
      },unavailable,{enableHighAccuracy:true,maximumAge:0,timeout:15000});
    }catch(error){
      unavailable(error);
    }
  }

  function centerPruningLocation(){
    const location = state.pruningLocation;
    if(location?.marker) location.map.panTo(location.marker.getLatLng());
  }

  function setupPruningMap(){
    const editor = state.pruningEditor;
    if(!editor) return;
    waitForMapContainer("mapPruning", () => {
      if(state.pruningEditor !== editor) return;
      const map = makeMap("mapPruning", "pruning");
      if(!map) return;
      const parcel = L.geoJSON(editor.parcel, {style:parcelStyle(true), interactive:false}).addTo(map);
      editor.layers = L.layerGroup().addTo(map);
      map.on("click", ({latlng}) => markPruningPoint([latlng.lng,latlng.lat]));
      const bounds = parcel.getBounds();
      if(bounds.isValid()) stabilizeMap(map, bounds, [32,32]);
      updatePruningEditor();
      startPruningLocation();
    });
  }

  function sameMapPoint(a,b){
    return Math.abs(a[0]-b[0]) < 1e-10 && Math.abs(a[1]-b[1]) < 1e-10;
  }

  function crossMapPoints(a,b,p){
    return (b[0]-a[0])*(p[1]-a[1]) - (b[1]-a[1])*(p[0]-a[0]);
  }

  function polygonEdges(ring){
    const points = ring.length > 1 && sameMapPoint(ring[0],ring.at(-1)) ? ring.slice(0,-1) : ring;
    return points.map((point,index)=>[point,points[(index+1)%points.length]]);
  }

  function pointOnMapSegment(point,a,b){
    return Math.abs(crossMapPoints(a,b,point)) < 1e-16 &&
      [0,1].every(axis=>point[axis]>=Math.min(a[axis],b[axis])-1e-10 && point[axis]<=Math.max(a[axis],b[axis])+1e-10);
  }

  function pointInRing(point,edges){
    let inside = false;
    for(const [a,b] of edges){
      if(pointOnMapSegment(point,a,b)) return 0;
      if((a[1]>point[1])!==(b[1]>point[1]) && point[0] < a[0]+(b[0]-a[0])*(point[1]-a[1])/(b[1]-a[1])) inside = !inside;
    }
    return inside ? 1 : -1;
  }

  function polygonEdgesCross([a,b],[c,d]){
    const opposite = (x,y)=>(x>1e-16&&y< -1e-16)||(x< -1e-16&&y>1e-16);
    return opposite(crossMapPoints(a,b,c),crossMapPoints(a,b,d)) &&
      opposite(crossMapPoints(c,d,a),crossMapPoints(c,d,b));
  }

  function pruningParcelBoundaries(geometry){
    const polygons = geometry.type==="MultiPolygon" ? geometry.coordinates : [geometry.coordinates];
    return polygons.map(rings=>rings.map(polygonEdges));
  }

  function pointInPruningParcel(point,[boundary,...holes]){
    return !!boundary?.length && pointInRing(point,boundary)>=0 && holes.every(hole=>pointInRing(point,hole)<=0);
  }

  function validPruningSegment(points, geometry){
    if(points.length!==2 || !points.every(isMapCoordinate) || sameMapPoint(points[0],points[1])) return false;
    const [a,b] = points;
    return pruningParcelBoundaries(geometry).some(rings=>{
      const inside = point=>pointInPruningParcel(point,rings);
      if(!points.every(inside)) return false;
      const borders = rings.flat();
      if(borders.some(border=>polygonEdgesCross([a,b],border))) return false;
      // Comprobar cada intervalo cuando la línea pasa por un vértice del perímetro.
      const axis = Math.abs(b[0]-a[0])>=Math.abs(b[1]-a[1]) ? 0 : 1;
      const cuts = [a,b,...borders.map(([vertex])=>vertex).filter(vertex=>pointOnMapSegment(vertex,a,b))]
        .sort((p,q)=>p[axis]-q[axis]);
      return cuts.slice(1).every((end,i)=>{
        const start = cuts[i];
        return inside([(start[0]+end[0])/2,(start[1]+end[1])/2]);
      });
    });
  }

  function updatePruningEditor(){
    const editor = state.pruningEditor;
    if(!editor) return;
    const segments = pruningSegments(state.work);
    const zones = pruningZones(state.work);
    $("pruningInstructions").textContent = state.savingPruning ? "Guardando la ficha de poda…"
      : editor.selecting ? "Selecciona una parra para editarla o borrarla."
      : editor.editingIndex !== null ? (editor.start ? "Toca el nuevo fin de la parra." : "Toca el nuevo comienzo de la parra.")
      : editor.start ? "Toca el fin de esta parra."
      : `${segments.length} ${segments.length===1 ? "tramo guardado" : "tramos guardados"} · toca el comienzo de una parra.`;
    $("pruningMarkActions").classList.toggle("hidden",editor.selecting);
    $("pruningSelectActions").classList.toggle("hidden",!editor.selecting);
    $("undoPruningPoint").disabled = state.savingPruning || !editor.start;
    $("selectPruningSegment").disabled = state.savingPruning || !!editor.start || editor.editingIndex !== null || !segments.length;
    $("removePruningSegment").disabled = state.savingPruning || editor.selected === null;
    $("editPruningSegment").disabled = state.savingPruning || editor.selected === null;
    $("cancelPruningEdit").classList.toggle("hidden",editor.editingIndex === null);
    $("savePruningProgress").disabled = state.savingPruning || !!editor.start || editor.selecting || editor.editingIndex !== null;
    $("finishPruningWork").disabled = $("savePruningProgress").disabled || !(segments.length || zones.length);
    if(!editor.layers) return;
    editor.layers.clearLayers();
    zones.forEach(zone=>{
      L.geoJSON(zone,{style:{color:"#b27325",weight:2,fillOpacity:.20},interactive:false}).addTo(editor.layers);
    });
    segments.forEach((segment,index)=>{
      const currentDay = segment.properties?.date === editor.context.date;
      const selected = editor.selected === index;
      const color = selected ? "#fff1a3" : currentDay ? "#f4bc4d" : "#ced4da";
      L.geoJSON(segment,{style:{color,weight:selected?5:3},interactive:editor.selecting})
        .bindTooltip(`Tramo ${index+1}`)
        .on("click",event=>{
          L.DomEvent.stopPropagation(event);
          if(!editor.selecting) return;
          editor.selected = index;
          updatePruningEditor();
        }).addTo(editor.layers);
      if(currentDay && !editor.selecting){
        const points = segment.geometry.coordinates;
        drawPruningEndpoint(points[0],"#2d855c","Comienzo",editor.layers);
        drawPruningEndpoint(points.at(-1),"#f4bc4d","Fin",editor.layers);
      }
    });
    if(editor.start) drawPruningEndpoint(editor.start,"#2d855c","Comienzo",editor.layers);
  }

  function drawPruningEndpoint([lng,lat],color,label,layer){
    L.circleMarker([lat,lng],{radius:4,color:"#fff",weight:1,fillColor:color,fillOpacity:1,interactive:false})
      .bindTooltip(label).addTo(layer);
  }

  async function storePruningSegments(segments){
    const previous = state.work.pruningSegments;
    (state.work.pruningChanges ||= []).push({at:Date.now(),before:clonePlain(previous||[]),after:clonePlain(segments)});
    state.work.pruningSegments = segments;
    if(saveActiveSnapshot(state.work) && await flushActive()) return true;
    state.work.pruningChanges.pop();
    if(previous === undefined) delete state.work.pruningSegments;
    else state.work.pruningSegments = previous;
    toast("No se pudo guardar el tramo de poda. Comprueba el almacenamiento y vuelve a intentarlo.");
    return false;
  }

  async function markPruningPoint(point){
    const editor = state.pruningEditor;
    if(!editor || editor.selecting || state.pruningWritePending || state.savingPruning || state.work?.id !== editor.workId || !isMapCoordinate(point)) return;
    if(!editor.start){
      const inside = pruningParcelBoundaries(editor.parcel.geometry).some(rings=>pointInPruningParcel(point,rings));
      if(!inside) return toast("Marca el comienzo dentro de la parcela.");
      editor.start = point;
      updatePruningEditor();
      return;
    }
    const points = [editor.start,point];
    if(!validPruningSegment(points,editor.parcel.geometry)){
      return toast("El fin debe ser distinto del comienzo y el tramo debe quedar dentro de la parcela.");
    }
    const original = editor.editingIndex === null ? null : pruningSegments(state.work)[editor.editingIndex];
    if(editor.editingIndex !== null && !original) return;
    const segment = original
      ? {...original,properties:{...original.properties,editedAt:Date.now()},geometry:{type:"LineString",coordinates:points}}
      : {type:"Feature",properties:{...editor.context,markedAt:Date.now()},geometry:{type:"LineString",coordinates:points}};
    const duplicate=pruningSegments(state.work).some(item=>item!==original && (item.geometry.coordinates.every((p,i)=>haversine({lng:p[0],lat:p[1]},{lng:points[i][0],lat:points[i][1]})<=1.5) || item.geometry.coordinates.every((p,i)=>haversine({lng:p[0],lat:p[1]},{lng:points[1-i][0],lat:points[1-i][1]})<=1.5)));
    if(duplicate&&!confirm("Posible tramo duplicado. ¿Marcar igualmente?"))return;
    const segments = original ? state.work.pruningSegments.map(item=>item===original ? segment : item)
      : [...(state.work.pruningSegments || []),segment];
    if(state.pruningWritePending)return;state.pruningWritePending=true;
    try{if(!await storePruningSegments(segments))return;}finally{state.pruningWritePending=false;}
    editor.editingIndex = null;
    editor.start = null;
    updatePruningEditor();
  }

  async function removePruningSegment(){
    const editor = state.pruningEditor;
    const work = state.work;
    if(!editor?.selecting || editor.selected===null || work?.id!==editor.workId || state.savingPruning) return;
    const segment = pruningSegments(work)[editor.selected];
    if(!segment || !confirm("¿Quitar el tramo de poda seleccionado?")) return;
    if(state.pruningWritePending)return;state.pruningWritePending=true;
    try{if(!await storePruningSegments(work.pruningSegments.filter(item=>item!==segment)))return;}finally{state.pruningWritePending=false;}
    editor.selected = null;
    editor.selecting = false;
    updatePruningEditor();
  }

  function setPruningMapExpanded(expanded){
    $("screen-pruning-zones").classList.toggle("pruning-map-expanded",expanded);
    $("expandPruningMap").textContent = expanded ? "Reducir mapa" : "Ampliar mapa";
    afterLayoutStable(()=>state.maps.pruning?.invalidateSize());
  }

  function leavePruningEditor(){
    setPruningMapExpanded(false);
    stopPruningLocation();
    state.pruningEditor = null;
    destroyMap("pruning","mapPruning");
  }

  function closePruningEditor(){
    const editor = state.pruningEditor;
    if(!editor || state.savingPruning) return;
    if((editor.start || editor.editingIndex !== null) && !confirm("¿Volver y descartar el marcado o la edición sin terminar?")) return;
    leavePruningEditor();
    show(editor.returnTo);
  }

  function returnToPruningParcels(work){
    if(state.selectedParcels.length>1){
      const parcel = state.selectedParcels.find(feature=>workMatchesParcel(work,feature,state.activeLayerSetId));
      if(parcel) setCurrentParcel(parcel);
      show("screen-work-type");
    }else{
      show(isValidParcelsGeoJSON(state.parcelsGeoJSON) ? "screen-parcel-select" : "screen-map-load");
    }
  }

  function closePruningVisit(work,at,completed,context){
    const label = completed ? "Poda de la parcela terminada" : "Avance de poda guardado";
    ensureTimeline(work);
    work.events = work.events || [];
    if(work.status==="trabajando") closeWorkSegment(at,label,work);
    else markCurrentStopResumed(at,work);
    if(completed){
      addEvent("Fin de poda",label,"Marcado manual",null,at,work);
      work.status = "finalizado";
      work.finishedAt = at;
      work.pruningClosure = {...context,at};
      freezeFinalSnapshot(work);
    }else{
      if(work.startedAt){
        const event = addEvent("Parada",label,"Poda de la parcela en curso",null,at,work);
        event.pruningCheckpoint = true;
        event.excludedFromStoppedTime = true;
        const stop = {id:"stop-"+event.id,eventId:event.id,at,reason:label,stoppedMs:0,excludedFromStoppedTime:true};
        work.stopLog.push(stop);
        work.currentStopId = stop.id;
      }
      work.status = "pendiente";
      work.pausedAt = at;
      work.pruningCheckpointAt = at;
    }
    work.savedAt = new Date().toISOString();
    return work;
  }

  async function savePruningParcel(completed){
    const editor = state.pruningEditor;
    const work = state.work;
    if(state.pruningWritePending || state.savingPruning || !isPruningWork(work) || workIsCompleted(work) ||
        (editor && (editor.workId!==work.id || editor.start || editor.selecting))) return;
    if(completed && !(pruningSegments(work).length || pruningZones(work).length)) return;
    if(completed && !confirm(`¿Confirmas que toda la parcela «${work.parcel}» está podada?`)) return;
    state.savingPruning = true;
    updatePruningEditor();
    try{
      const at = editor?.finishAt || Date.now();
      if(work.interruptionPending && !resolveInterruption(work,at))return;
      const snapshot = closePruningVisit(clonePlain(work),at,completed,editor?.context || pruningContext(work,at));
      if(!await archiveWorkSnapshot(snapshot)){
        toast("No se pudo archivar el avance. La ficha activa se conserva para volver a intentarlo.");
        return;
      }
      removeActiveRecord(snapshot);
      leavePruningEditor();
      state.reportParentGroup = null;
      if(completed){
        state.work = snapshot;
        state.reportWork = normalizeWorkForReport(snapshot,"work");
        state.reportOrigin = "work";
        show("screen-report");
      }else{
        state.work = null;
        state.reportWork = null;
        returnToPruningParcels(work);
      }
    }finally{
      state.savingPruning = false;
      updatePruningEditor();
    }
  }

  function updateLiveStats(){
    if(!state.work) return;
    $("distanceKm").textContent = (state.work.distanceM/1000).toFixed(2).replace(".", ",");
    $("refillCount").textContent = String(state.work.refills);
    updateWindUi();
  }

  async function updateWakeLock(){
    const desired=state.work?.status==='trabajando'&&!document.hidden;
    if(!desired){if(state.wakeLock){const lock=state.wakeLock;state.wakeLock=null;await lock.release().catch(()=>{});}return;}
    if(state.wakeLock||state.wakePending||!navigator.wakeLock)return;
    state.wakePending=true;try{const lock=await navigator.wakeLock.request('screen');if(state.work?.status!=='trabajando'||document.hidden){await lock.release();return;}state.wakeLock=lock;lock.addEventListener('release',()=>{if(state.wakeLock===lock)state.wakeLock=null;});}catch{}finally{state.wakePending=false;}
  }
  function tick(){
    if(!state.wakeAttempt||Date.now()-state.wakeAttempt>15000){state.wakeAttempt=Date.now();updateWakeLock();}
    const now = Date.now();
    checkExecutionGap(now);
    if(state.work){
      if(!isPruningWork(state.work)&&state.work.status==="trabajando"&&!document.hidden&&now-(state.work.lastActiveTickAt||state.work.startedAt||now)>=10000){state.work.lastActiveTickAt=now;persistActiveWork();}
      if(isPruningWork(state.work) && state.work.status === "trabajando" && !state.pruningEditor && !document.hidden &&
          now - (state.work.pruningCheckpointAt ?? state.work.lastSegmentAt ?? now) >= PRUNING_AUTOSAVE_MS &&
          now - state.lastStorageWarningAt >= PRUNING_AUTOSAVE_MS){
        savePruningCheckpoint(now);
      }
      const liveTimeline = workTimeline(state.work, liveClock(state.work, now), {includeOpen:true});
      const pruning = isPruningWork(state.work);
      $("totalTime").textContent = fmtTime(timelineWallMs(liveTimeline));
      $("liveActiveTime").textContent=fmtTime(liveTimeline.activeMs);
      $("livePauseTime").textContent=fmtTime(liveTimeline.stoppedMs);
      if(!pruning&&state.work.status==="trabajando")$("workStateLabel").textContent=state.work.gpsGapOpen||!state.currentPos||classifyPoint(state.currentPos,null)!=="valido"?"Trabajando · sin GPS fiable":"Trabajando";
      $("partialTime").textContent = fmtTime(pruning && state.work.status !== "trabajando"
        ? 0 : currentSegmentMs(state.work, now, {live:true}));
      checkWindPrompt();
    }
    requestAnimationFrame(() => setTimeout(tick, 1000));
  }

  async function saveFinishedWork(work){
    ensureTimeline(work);
    recoverRouteForReport(work);
    freezeFinalSnapshot(work);
    work.savedAt = new Date().toISOString();
    const finished = normalizeWorkForReport(serializeWork(work), "history");
    if(await archiveWorkSnapshot(finished)){
      removeActiveRecord(work);
      return true;
    }
    if(saveActiveSnapshot(work)){
      toast("El cierre sigue guardado como ficha activa para recuperarlo en la próxima apertura.");
    }else if(exportWorkBackup(work,"emergencia_trabajo_finalizado_sin_almacenamiento")){
      toast("No se pudo archivar el cierre. Comprueba la descarga del JSON de recuperación.");
    }else{
      toast("No se pudo archivar el cierre ni descargar el JSON de recuperación.");
    }
    return false;
  }

  function serializeWork(w){
    const out = {
      ...clonePlain(w),
      parcelFeature: w.parcelFeature || resolveWorkParcel(w) || null
    };
    ensureTimeline(out);
    recoverRouteForReport(out);
    if(workIsCompleted(out)) freezeFinalSnapshot(out);
    return out;
  }

  function downsamplePoints(points=[], max=1600){
    if(!Array.isArray(points) || points.length <= max) return points || [];
    const step = Math.ceil(points.length / max);
    return points.filter((_, i) => i === 0 || i === points.length - 1 || i % step === 0);
  }

  function compactWorkForHistory(w){
    const copy = serializeWork(w);
    return {
      ...copy,
      parcelFeature: null,
      pointsOriginal: downsamplePoints(copy.pointsOriginal || [], 600),
      pointsClean: downsamplePoints(copy.pointsClean || [], 1600),
      incidents: (copy.incidents || []).map(i => ({...i, photo: null})),
      compactedForStorage: true
    };
  }

  function historyWithSnapshot(snap){
    const merged = mergeWorkSnapshots(getHistoryEntries(),[snap]);
    const selected = merged.get(snap.id);
    merged.delete(snap.id);
    return [selected,...merged.values()].filter(Boolean);
  }

  function writeLocalWork(work){
    const key = LS.historyRecord+work.id;
    const saved = storage.get(key);
    if(isWorkRecord(saved) && compareWorkSnapshots(work,saved) < 0) return true;
    return storage.set(key,work);
  }

  async function archiveWorkSnapshot(work){
    const snap=serializeWork(work);
    await state.activeQueue.catch(()=>{});
    const durable=await queueArchiveWrite(snap);
    if(durable){state.historyCache=historyWithSnapshot(snap);writeLocalWork(snap);return true;}
    if(writeLocalWork(snap)){state.historyCache=historyWithSnapshot(snap);return true;}
    storageWarning('No se pudo archivar');return false;
  }

  function saveHistorySnapshot(work,savedAt=new Date().toISOString()){
    const snap=serializeWork(work);
    snap.savedAt = savedAt;
    const hist=historyWithSnapshot(snap);
    state.historyCache=hist;
    // La ficha íntegra ya se envió a IndexedDB antes de intentar la copia compactada.
    if(!snap.compactedForStorage) queueArchiveWrite(snap);
    return writeLocalWork(snap);
  }

  function safeFileNamePart(value){
    return String(value || "trabajo").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50) || "trabajo";
  }

  function exportWorkBackup(work, reason="backup"){
    try{
      const snap = serializeWork(work);
      const backup = {
        exportedAt: new Date().toISOString(),
        reason,
        version: VERSION,
        warning: "Copia completa previa a guardado compacto. Conservar este archivo si el historial local no puede guardar todos los datos.",
        work: snap
      };
      const name = `PAZO_BAION_BACKUP_${safeFileNamePart(snap.parcel)}_${safeFileNamePart(snap.type)}_${Date.now()}.json`;
      const blob = new Blob([JSON.stringify(backup, null, 2)], {type:"application/json"});
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1500);
      return true;
    }catch(err){
      console.warn("No se pudo generar backup previo a compactación", err);
      return false;
    }
  }

  function authorizeCompactedHistorySave(work, context="trabajo"){
    const ok = confirm(
      "No se pudo guardar el " + context + " completo en el historial local.\n\n" +
      "Para evitar pérdida silenciosa de datos, la app generará ahora una copia de seguridad completa en formato JSON antes de intentar un guardado compacto.\n\n" +
      "El guardado compacto puede reducir puntos GPS y no conservar fotos dentro del historial local.\n\n" +
      "¿Generar backup y continuar?"
    );
    if(!ok) return false;
    const exported = exportWorkBackup(work, "previo_a_guardado_compacto_" + context.replace(/\s+/g, "_"));
    if(!exported){
      return confirm(
        "No se pudo generar la copia de seguridad automática.\n\n" +
        "¿Autorizar igualmente el guardado compacto?"
      );
    }
    return confirm(
      "Se ha solicitado la descarga de la copia de seguridad completa.\n\n" +
      "¿Autorizar ahora el guardado compacto en el historial local?"
    );
  }

  function saveHistorySnapshotProtected(work, context="trabajo"){
    const savedAt = new Date().toISOString();
    if(saveHistorySnapshot(work,savedAt)) return true;
    if(!authorizeCompactedHistorySave(work, context)){
      toast("Guardado compacto cancelado. El trabajo no se ha compactado sin autorización.");
      return false;
    }
    const compact = compactWorkForHistory(work);
    const ok = saveHistorySnapshot(compact,savedAt);
    if(ok) toast("Se guardó una versión compacta en historial local. Conserva el backup descargado como copia completa.");
    else toast("No se pudo guardar ni la versión compacta. Conserva el backup descargado.");
    return ok;
  }

  function openIncident(context="work"){
    $("incidentNotes").value = "";
    $("newIncidentType").value = "";
    $("incidentPhoto").value = "";
    $("incidentModal").dataset.context = context;
    $("incidentModal").classList.remove("hidden");
  }
  function closeIncident(){ $("incidentModal").classList.add("hidden"); }

  function getIncidentColor(type){
    const defaults = window.PAZO_BAION_DEFAULTS.incidentColors;
    return defaults[type] || "#808080";
  }

  function getCurrentGpsPosition(){
    return new Promise((resolve, reject) => {
      if(!navigator.geolocation) return reject(new Error("GPS no disponible"));
      navigator.geolocation.getCurrentPosition(pos => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          speed: pos.coords.speed,
          time: pos.timestamp,
          device: navigator.userAgent
        });
      }, err => reject(err), { enableHighAccuracy:true, maximumAge:0, timeout:12000 });
    });
  }

  function freshPosition(p){
    return p && isValidRoutePoint(p) && Number.isFinite(p.time) && Math.abs(Date.now()-p.time)<=30000;
  }

  async function compressPhoto(file){
    if(!file) return null;
    const dataUrl = await new Promise((resolve,reject)=>{
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const img = await new Promise((resolve,reject)=>{
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = dataUrl;
    });
    const maxSide = 1280;
    let {width, height} = img;
    const scale = Math.min(1, maxSide / Math.max(width, height));
    width = Math.round(width * scale);
    height = Math.round(height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL("image/jpeg", 0.72);
  }

  async function saveIncident(){
    const btn = $("saveIncident");
    btn.disabled = true;
    const originalText = btn.textContent;
    btn.textContent = "Guardando...";
    try{
      let p = freshPosition(state.currentPos) ? state.currentPos : null;
      if(!p){
        try{
          $("incidentNotes").placeholder = "Obteniendo posición GPS...";
          p = await getCurrentGpsPosition();
          state.currentPos = p;
        }catch(err){
          const ok = confirm("No se pudo obtener una coordenada GPS precisa para esta incidencia. ¿Guardar sin coordenada? Quedará marcado en el informe.");
          if(!ok) return;
        }
      }

      let photo = null;
      const file = $("incidentPhoto").files?.[0];
      if(file) photo = await compressPhoto(file);

      const inc = {
        id: "inc-" + Date.now(),
        at: new Date().toISOString(),
        timeLabel: new Date().toLocaleTimeString("es-ES", {hour:"2-digit", minute:"2-digit"}),
        parcel: state.selectedParcelName || "Sin parcela",
        parcelId:$("incidentModal").dataset.context==="work"?state.work?.parcelId:parcelIdentity(state.selectedFeature), parcelLayerSetId:$("incidentModal").dataset.context==="work"?state.work?.parcelLayerSetId:state.activeLayerSetId,
        type: $("incidentType").value,
        status: $("incidentStatus").value,
        notes: $("incidentNotes").value.trim(),
        lat: isValidRoutePoint(p) ? p.lat : null,
        lng: isValidRoutePoint(p) ? p.lng : null,
        accuracy: p?.accuracy ?? null,
        gpsMissing: !p,
        photo
      };

      const all = storage.get(LS.incidents, []);
      const belongsToWork = $("incidentModal").dataset.context === "work" && state.work && !workIsCompleted(state.work) && state.work.parcel === inc.parcel;
      if(belongsToWork){
        state.work.incidents = state.work.incidents || [];
        state.work.incidents.push(inc);
        if(!saveActiveSnapshot(state.work) || !await flushActive()){
          state.work.incidents.pop();
          toast("No se pudo guardar la incidencia dentro del trabajo activo. No se ha confirmado su guardado.");
          return;
        }
      }
      if(!storage.set(LS.incidents, [inc, ...all])){
        if(belongsToWork){
          state.work.incidents.pop();
          saveActiveSnapshot(state.work);
        }
        toast("No hay espacio o permiso suficiente para guardar la incidencia. No se ha confirmado el registro.");
        return;
      }
      if(belongsToWork) updateRouteLayers();
      closeIncident();
      if(state.maps.parcel) drawParcelIncidentMarkers(state.maps.parcel);
      toast("Incidencia guardada localmente.");
    } finally {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  }

  function addIncidentType(){
    const v = $("newIncidentType").value.trim();
    if(!v) return;
    const lists = storage.get(LS.lists, {});
    lists.incidentTypes = Array.from(new Set([...(lists.incidentTypes||[]), v]));
    storage.set(LS.lists, lists);
    initLists();
    $("incidentType").value = v;
    $("newIncidentType").value = "";
  }

  function clonePlain(obj){
    if(!obj) return obj;
    try{ return JSON.parse(JSON.stringify(obj)); }
    catch(err){ return {...obj}; }
  }

  function isValidRoutePoint(p){
    if(!p || p.lat === null || p.lat === undefined || p.lat === "" || p.lng === null || p.lng === undefined || p.lng === "") return false;
    const lat = Number(p.lat), lng = Number(p.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  }

  function cleanRoutePoints(points){
    return (Array.isArray(points) ? points : [])
      .filter(isValidRoutePoint)
      .map(p => ({...p, lat:Number(p.lat), lng:Number(p.lng), time: toMs(p.time) || p.time || null}));
  }

  function recoverRouteForReport(w){
    if(!w) return [];
    w.pointsClean = cleanRoutePoints(w.pointsClean);
    w.pointsOriginal = cleanRoutePoints(w.pointsOriginal);
    if(w.routeFormat===99 || w.pointsClean.length > 1) return w.pointsClean;
    const usableOriginal = w.pointsOriginal.filter(p => p.quality === "valido");
    if(usableOriginal.length > 1){
      w.pointsClean = downsamplePoints(usableOriginal, 1600);
      w.routeRebuiltFromOriginal = true;
      return w.pointsClean;
    }
    const eventPts = (w.events || []).filter(isValidRoutePoint).map(ev => ({lat:Number(ev.lat), lng:Number(ev.lng), time:eventMs(ev) || null, quality:"evento"}));
    if(eventPts.length > 1){
      w.pointsClean = eventPts;
      w.routeRebuiltFromEvents = true;
      return w.pointsClean;
    }
    return w.pointsClean || [];
  }

  function normalizeWorkForReport(work, origin="work"){
    if(!work) return null;
    const w = clonePlain(work);
    if(w.isTreatmentGroup){w.reportOrigin=origin;return w;}
    ensureTimeline(w);
    recoverRouteForReport(w);
    const completedByData = workIsCompleted(w) || !!inferFinishedAt(w) || !!w.finalSnapshot?.finishedAt;
    if(completedByData){
      w.finishedAt = toMs(w.finishedAt) || inferFinishedAt(w) || toMs(w.finalSnapshot?.finishedAt) || lastKnownWorkAt(w);
      w.status = "finalizado";
      freezeFinalSnapshot(w);
    }
    if(w.routeFormat===99)w.routeSections=routeSections(w);
    w.reportOrigin = origin;
    return w;
  }

  function getReportWork(){
    if(state.reportWork) return normalizeWorkForReport(state.reportWork, state.reportOrigin || "work");
    if(state.work) return normalizeWorkForReport(state.work, "work");
    const first = getHistoryEntries()[0] || null;
    return first ? normalizeWorkForReport(first, "history") : null;
  }

  function resetReportTabs(){
    // Beta v9.4: la pantalla de informe ya no usa pestañas.
    // Se conserva la función para no romper llamadas existentes.
  }

  async function openReportForWork(work, origin="work", historyIndex=null, parentGroup=null){
    const revision = ++state.navigationRevision;
    const w=normalizeWorkForReport(work,origin);
    if(origin==='history')await fillMissingReportGeometry(w);
    if(state.navigationRevision !== revision) return;
    state.reportWork=w;
    if($('reportRecordActions'))$('reportRecordActions').open=false;
    if($('reportTreatmentParts'))$('reportTreatmentParts').open=false;
    state.reportOrigin=origin;
    state.reportHistoryIndex=historyIndex;
    state.reportParentGroup=parentGroup;
    resetReportTabs();
    show("screen-report");
  }

  function parcelIdentity(feature){
    if(!feature) return "";
    const explicit = PBGPS99.explicitId(feature);
    return explicit !== undefined && explicit !== null ? String(explicit) : JSON.stringify(feature.geometry?.coordinates || []).slice(0,180);
  }

  function workMatchesParcel(work, feature, layerSetId){
    if(!feature) return false;
    const identity = parcelIdentity(feature);
    if(work.parcelLayerSetId != null && String(work.parcelLayerSetId) !== String(layerSetId)) return false;
    const aliases=Array.isArray(feature.properties?._pbgpsAliases)?feature.properties._pbgpsAliases:[];
    if(work.parcelId != null && String(work.parcelId) !== identity && !aliases.includes(String(work.parcelId))) return false;
    if(work.parcelLayerSetId!=null && work.parcelId!=null && (PBGPS99.explicitId(feature)===String(work.parcelId)||aliases.includes(String(work.parcelId))))return state.parcelsGeoJSON?.features.filter(f=>parcelIdentity(f)===identity).length===1;
    if(work.parcelLayerSetId==null && String(work.parcelId||'').startsWith('pbgps-') && identity===String(work.parcelId))return true;
    const geometry = JSON.stringify(feature.geometry?.coordinates || []);
    if(work.parcelFeature?.geometry) return JSON.stringify(work.parcelFeature.geometry.coordinates) === geometry;
    const matches = matchingWorkParcels(work,state.parcelsGeoJSON);
    return matches.length === 1 && JSON.stringify(matches[0].geometry.coordinates) === geometry;
  }

  function matchingWorkParcels(work,layers){
    if(!work?.parcel || !Array.isArray(layers?.features)) return [];
    const name = String(work.parcel).trim().toLocaleLowerCase('es');
    return layers.features.filter(feature=>isParcelFeature(feature) &&
      (work.parcelId != null && (PBGPS99.explicitId(feature)===String(work.parcelId) || parcelAliases(feature).includes(String(work.parcelId))) || String(featureName(feature)).trim().toLocaleLowerCase('es') === name &&
      (work.parcelId == null || parcelIdentity(feature) === String(work.parcelId) || parcelAliases(feature).includes(String(work.parcelId)))));
  }

  function resolveWorkParcel(work){
    if(!work || work.reportGeometryAmbiguous ||
        (work.parcelLayerSetId != null && String(work.parcelLayerSetId) !== String(state.activeLayerSetId))) return null;
    const matches = matchingWorkParcels(work,state.parcelsGeoJSON);
    return matches.length === 1 ? matches[0] : null;
  }

  function workUsesActiveLayers(work,feature){
    const active = resolveWorkParcel(work);
    return !!(active && feature?.geometry && JSON.stringify(active.geometry) === JSON.stringify(feature.geometry));
  }

  function reportTotalMs(w){
    if(!w) return 0;
    if(w.isTreatmentGroup)return Number(w._combinedTime?.elapsedMs)||0;
    const clock = reportClock(w);
    const tl = workTimeline(w, clock, {includeOpen:true});
    if(tl && (tl.startedAt || tl.elapsedMs)) return Math.max(0, tl.elapsedMs);
    if(workIsCompleted(w) && w.finalSnapshot && isFinite(Number(w.finalSnapshot.elapsedMs))){
      return Math.max(0, Number(w.finalSnapshot.elapsedMs));
    }
    const started = toMs(w?.startedAt);
    return started ? Math.max(0, clock - started) : 0;
  }

  function timelineWallMs(tl){
    const unknown=(tl?.stops||[]).filter(st=>st.excludedFromStoppedTime).reduce((sum,st)=>sum+Math.max(0,(toMs(st.resumedAt)||0)-(toMs(st.at)||0)),0);
    return Math.max(0,Number(tl?.elapsedMs)||0)+unknown;
  }
  function reportWallMs(w){
    if(!w)return 0;
    if(w.isTreatmentGroup)return (w.partWorks||[]).reduce((sum,part)=>sum+reportWallMs(part),0);
    const tl=workTimeline(w,reportClock(w),{includeOpen:true});
    return tl?.startedAt?timelineWallMs(tl):reportTotalMs(w);
  }
  function reportEffectiveActiveMs(w){
    if(w?.isTreatmentGroup)return Number(w._combinedTime?.activeMs)||0;
    return w ? activeElapsedMs(w, reportClock(w), {live:false}) : 0;
  }

  function reportStoppedMs(w){
    if(w?.isTreatmentGroup)return Number(w._combinedTime?.stoppedMs)||0;
    return w ? stoppedElapsedMs(w, reportClock(w), {live:false}) : 0;
  }

  function dailyWorkBreakdown(w){
    if(w?.isTreatmentGroup){
      const days=new Map();
      (w.partWorks||[]).forEach(part=>dailyWorkBreakdown(part).forEach(d=>{
        const prev=days.get(d.date)||{date:d.date,activeMs:0,stoppedMs:0,segments:0};
        prev.activeMs+=(d.activeMs||0);prev.stoppedMs+=(d.stoppedMs||0);prev.segments+=(d.segments||0);
        days.set(d.date,prev);
      }));
      return [...days.values()].sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    }
    const daily = new Map();
    const add = (ms, kind, duration) => {
      const date = localDayIso(new Date(ms));
      const item = daily.get(date) || {date, activeMs:0, stoppedMs:0, segments:0};
      if(kind === "active") {item.activeMs += duration; item.segments += 1;}
      else item.stoppedMs += duration;
      daily.set(date, item);
    };
    const split=(start,end,kind,excluded=false)=>{
      if(excluded) return;
      let at=toMs(start), finish=toMs(end);
      if(!at || !finish || finish<at) return;
      while(at < finish){
        const d = new Date(at);
        const midnight=new Date(d.getFullYear(),d.getMonth(),d.getDate()+1).getTime();
        const close=Math.min(midnight,finish);
        add(at,kind,close-at);
        at=close;
      }
    };
    const tl=workTimeline(w,reportClock(w),{includeOpen:true});
    (tl.segments||[]).forEach(seg=>split(seg.startAt,seg.endAt,"active"));
    (tl.stops||[]).forEach(st=>{if(st.technicalWorkedMs){
      // Solo se conoce la duración declarada, no su distribución dentro del intervalo.
      add(toMs(st.at),"active",st.technicalWorkedMs);
      if(st.stoppedMs)add(toMs(st.at),"stopped",st.stoppedMs);
    }else split(st.at,st.resumedAt,"stopped",!!st.excludedFromStoppedTime);});
    return [...daily.values()].sort((a,b)=>a.date.localeCompare(b.date));
  }

  function pruningWorkDays(work){
    return pruningReportDays(work).map(day=>day.date);
  }

  function pruningMarkDate({properties}){
    const day = new Date(`${properties?.date}T12:00:00`);
    if(Number.isFinite(day.getTime()) && localDayIso(day) === properties.date) return properties.date;
    const markedAt = toMs(properties?.markedAt);
    const markedDay = markedAt == null ? null : new Date(markedAt);
    return markedDay && Number.isFinite(markedDay.getTime()) ? localDayIso(markedDay) : null;
  }

  function pruningReportDays(work){
    const days = new Map(dailyWorkBreakdown(work).filter(day=>day.activeMs > 0).map(day=>[day.date,{...day,marked:0}]));
    for(const mark of [...pruningSegments(work),...pruningZones(work)]){
      const date = pruningMarkDate(mark);
      if(!date) continue;
      const entry = days.get(date) || {date,activeMs:0,stoppedMs:0,segments:0,marked:0};
      entry.marked++;
      days.set(date,entry);
    }
    return [...days.values()].sort((a,b)=>a.date.localeCompare(b.date));
  }

  function workJornadas(work){
    if(work.isTreatmentGroup){
      return (work.partWorks || []).flatMap(part=>workJornadas(part).map(day=>({...day,parcel:part.parcel})));
    }
    const first = work.day || {};
    const days = new Map();
    const add = (date,configuration={})=>{
      const {operator='',tractor='',sprayer='',notes=''} = configuration;
      const entry = {date,operator,tractor,sprayer,notes};
      days.set(JSON.stringify(entry),entry);
    };
    const start = toMs(work.startedAt) || eventMs(eventByName(work,"comienzo"));
    const originalDate = start ? localDayIso(new Date(start)) : first.date || null;
    const segments = (work.segments || []).filter(segment=>toMs(segment.startAt));
    if(!segments.some(segment=>localDayIso(new Date(toMs(segment.startAt))) === originalDate) && (originalDate || Object.keys(first).length)){
      add(originalDate,first);
    }
    for(const segment of segments){
      const at = toMs(segment.startAt);
      const date = localDayIso(new Date(at));
      const configuration = segment.jornada || {
        ...(date === originalDate ? first : {}), operator:segment.operator || (date === originalDate ? first.operator : "")
      };
      const end = toMs(segment.endAt) || (work.status === "trabajando" ? reportClock(work) : null);
      add(date,configuration);
      const nextDay = new Date(at);
      nextDay.setHours(24,0,0,0);
      while(end && nextDay.getTime() < end){
        add(localDayIso(nextDay),configuration);
        nextDay.setDate(nextDay.getDate()+1);
      }
    }
    return [...days.values()].sort((a,b)=>String(a.date || '').localeCompare(String(b.date || '')));
  }

  function pruningParcelKey(work){
    if(work.parcelLayerSetId && work.parcelId != null) return JSON.stringify([work.parcelLayerSetId,work.parcelId]);
    if(work.parcelFeature?.geometry) return JSON.stringify(work.parcelFeature.geometry);
    return work.id;
  }

  function pruningTimeForDay(work,operator,start,end){
    const clock = reportClock(work);
    const segments = work.segments?.length ? work.segments : workTimeline(clonePlain(work),clock).segments;
    let activeMs = 0;
    let firstAt = Infinity;
    for(const segment of segments){
      if((segment.pruningOperator || work.day?.operator) !== operator) continue;
      const startedAt = toMs(segment.startAt);
      const endedAt = toMs(segment.endAt) || (work.status==="trabajando" ? clock : null);
      if(!startedAt || !endedAt) continue;
      const from = Math.max(start,startedAt);
      const to = Math.min(end,endedAt);
      if(to<=from) continue;
      activeMs += to-from;
      firstAt = Math.min(firstAt,from);
    }
    return {activeMs,firstAt};
  }

  function buildPruningDayReport(date,operator,works=pruningHistoryEntries()){
    const report = {date,operator,parcels:[],activeMs:0,segmentCount:0};
    const midnight = new Date(`${date}T00:00:00`);
    const start = midnight.getTime();
    if(!operator || !Number.isFinite(start) || localDayIso(midnight)!==date) return report;
    midnight.setDate(midnight.getDate()+1);
    const end = midnight.getTime();
    const parcels = new Map();
    for(const work of works){
      if(!isPruningWork(work)) continue;
      const segments = pruningSegments(work).filter(segment=>pruningMarkDate(segment)===date && segment.properties?.operator===operator);
      const {activeMs,firstAt} = pruningTimeForDay(work,operator,start,end);
      const finishedAt = inferFinishedAt(work);
      const closure = work.pruningClosure;
      const closedByOperator = closure?.date===date && closure.operator===operator && !!finishedAt;
      if(!segments.length && !activeMs && !closedByOperator) continue;
      const key = pruningParcelKey(work);
      const parcel = parcels.get(key) || {
        name:work.parcel || "Parcela sin nombre", parcelFeature:work.parcelFeature || null,
        completed:false, pruningSegments:[], activeMs:0, firstAt:Infinity
      };
      parcel.activeMs += activeMs;
      parcel.pruningSegments.push(...segments);
      parcel.parcelFeature ||= work.parcelFeature || null;
      parcel.completed ||= !!finishedAt && finishedAt < end;
      parcel.firstAt = Math.min(parcel.firstAt,firstAt,toMs(closure?.at)||Infinity,...segments.map(segment=>toMs(segment.properties?.markedAt)||Infinity));
      parcels.set(key,parcel);
    }
    report.parcels = [...parcels.values()].sort((a,b)=>a.firstAt-b.firstAt || a.name.localeCompare(b.name,"es"));
    for(const parcel of report.parcels){
      report.activeMs += parcel.activeMs;
      report.segmentCount += parcel.pruningSegments.length;
    }
    return report;
  }

  function refreshPruningDayOperators(){
    const select = $("pruningDayOperator");
    const chosen = select.value;
    const current = getTerminalOperator();
    const operators = new Set(current ? [current] : []);
    for(const work of pruningHistoryEntries()){
      for(const name of workOperators(work)) operators.add(name);
    }
    select.replaceChildren();
    const names = [...operators].sort((a,b)=>a.localeCompare(b,"es"));
    for(const name of names.length ? names : [""]){
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name || "Sin operarios registrados";
      select.append(option);
    }
    select.value = operators.has(chosen) ? chosen : current || names[0] || "";
    renderPruningDayReport();
  }

  function openPruningDayReport(){
    $("pruningDayDate").value ||= todayIso();
    show("screen-pruning-day-report");
    refreshPruningDayOperators();
  }

  function renderPruningDayReport(){
    const report = buildPruningDayReport($("pruningDayDate").value,$("pruningDayOperator").value);
    $("downloadPruningDayReport").disabled = !report.parcels.length;
    $("pruningDaySummary").textContent = report.parcels.length
      ? `${report.parcels.length} ${report.parcels.length===1 ? "parcela" : "parcelas"} · ${report.segmentCount} ${report.segmentCount===1 ? "tramo" : "tramos"} · ${fmtTime(report.activeMs)} de trabajo`
      : "No hay poda registrada para esta fecha y operario.";
    $("pruningDayParcels").innerHTML = report.parcels.map(parcel=>`
      <article class="v984-day-parcel">
        <h2>${escapeHtml(parcel.name)}</h2>
        <p>${parcel.completed ? "Terminada" : "En curso"} · ${parcel.pruningSegments.length} ${parcel.pruningSegments.length===1 ? "tramo" : "tramos"} · ${fmtTime(parcel.activeMs)}</p>
        <div class="v991-day-map">${routeSvgForPrint({...parcel,type:"Poda"})}</div>
      </article>`).join("");
    const cards=[...$("pruningDayParcels").querySelectorAll(".v991-day-map")];
    report.parcels.forEach((parcel,i)=>window.PBGPSReportMap.create({...parcel,routeSections:[]}).then(image=>{
      if(!image||!cards[i]?.isConnected)return;
      const img=document.createElement("img");img.src=image.data;img.alt="Ortofoto de la parcela con tramos de esta jornada";img.className="v991-ortho";
      const label=document.createElement("small");label.textContent=image.source+" · amarillo: perímetro; ocre: tramos de esta jornada. Pendientes no inventados.";
      cards[i].replaceChildren(img,label);
    }));
  }

  async function exportPruningDayReport(){
    const report = buildPruningDayReport($("pruningDayDate").value,$("pruningDayOperator").value);
    if(!report.parcels.length) return;
    if(!window.PAZO_BAION_PDF) return toast("El generador de PDF no está disponible.");
    const btn=$("downloadPruningDayReport");if(btn.disabled)return;btn.disabled=true;
    try{
      await Promise.all(report.parcels.map(async parcel=>{parcel.mapImage=await window.PBGPSReportMap.create({...parcel,routeSections:[]});}));
      const blob = window.PAZO_BAION_PDF.createDocument({pruningDay:report});
      const filename = `PAZO_BAION_PODA_${report.date}_${safeFileNamePart(report.operator)}.pdf`;
      downloadBlob(filename,blob,"application/pdf");
    }catch(err){
      console.error("No se pudo generar el informe diario de poda",err);
      toast("No se pudo generar el PDF diario de poda. Vuelve a intentarlo.");
    }finally{renderPruningDayReport();}
  }

  function dateTimeLabelIfAvailable(x){ return x ? dateTimeLabelFromMs(x) : "—"; }

  function reportAverageSpeed(w){
    const activeHours = reportEffectiveActiveMs(w) / 3600000;
    if(!activeHours || !isFinite(activeHours)) return null;
    return (w.distanceM || 0) / 1000 / activeHours;
  }

  function reportEmpty(text){
    return `<div class="report-empty">${escapeHtml(text)}</div>`;
  }

  function reportKpi(label, value, note=""){
    return `<div class="report-kpi"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ""}</div>`;
  }

  function renderWorkJornadas(w, days=workJornadas(w)){
    if(!days.length || (days.length === 1 && !w.isTreatmentGroup)) return "";
    return `<div class="report-section-title">Configuración por jornada</div>
      <div class="report-list">${days.map(day=>`<div>
        <strong>${escapeHtml([day.parcel,dateLabelDMY(day.date)].filter(Boolean).join(" · "))}</strong>
        <span>Operario · ${escapeHtml(day.operator || "Sin dato")}</span>
        <span>Tractor · ${escapeHtml(day.tractor || "Sin dato")}</span>
        <span>Atomizador / cisterna · ${escapeHtml(day.sprayer || "Sin dato")}</span>
        ${day.notes ? `<span>Observaciones · ${escapeHtml(day.notes)}</span>` : ""}
      </div>`).join("")}</div>`;
  }

  function bindReportFinalActions(w){
    const shareBtn = $("shareFinalReportBtn");
    const printBtn = $("printFinalReportBtn");
    if(shareBtn) shareBtn.onclick = () => shareReportSummary(w);
    if(printBtn) printBtn.onclick = () => exportDocumentPdf(w);
  }

  function renderReport(){
    try{
      const w = getReportWork();
      if(!w){
        if($("reportTitle")) $("reportTitle").textContent = "Informe de trabajo";
        const pendingActions = $("pendingWorkActions");
        if(pendingActions) pendingActions.classList.add("hidden");
        const finalActions = $("reportFinalActions");
        if(finalActions) finalActions.classList.add("hidden");
        $("reportContent").innerHTML = reportEmpty("No hay trabajo para informar.");
        $("reportMap").classList.add("hidden");
        $("reportMapShell").classList.add("hidden");
        return;
      }
      ensureTimeline(w);
      renderTreatmentIdentity(w);
      const completed = workIsCompleted(w);
      if($("reportTitle")) $("reportTitle").textContent = completed ? "Informe de trabajo" : "Trabajo pendiente";
      $("reportSubtitle").textContent = w.isTreatmentGroup
        ? `${treatmentCaption(w)} · ${w.partWorks.length} fichas`
        : (treatmentCaption(w) ? `${treatmentCaption(w)} · ${w.parcel}` : (completed ? `${w.parcel} · ${w.type}` : `${w.parcel} · ${w.type} · pendiente de terminar`));
      $("reportStatusChip").textContent = completed ? "Informe definitivo" : "";
      $("reportStatusChip").classList.toggle("hidden", !completed);
      $("reportStatusChip").style.background = completed ? "#eaf6e9" : "#fff4e6";
      $("reportStatusChip").style.color = completed ? "#2f7d44" : "#8b520e";
      const pendingActions = $("pendingWorkActions");
      if(pendingActions)pendingActions.classList.toggle('hidden',completed||!!w.isTreatmentGroup);
      const pruning = isPruningWork(w);
      setPendingActionBusy(state.finishingWorks.has(w.id));
      $("resumePendingWorkBtn").textContent = pruning ? "Retomar poda" : "Retomar / continuar";
      $("finishPendingWorkBtn").textContent = pruning ? "Abrir mapa de poda" : "Terminar trabajo";
      $("nextPruningParcelBtn").classList.toggle("hidden", !(pruning && completed && state.reportOrigin==="work"));
      const finalActions = $("reportFinalActions");
      if(finalActions) finalActions.classList.remove("hidden");
      $("printFinalReportBtn").textContent = completed ? "Generar / guardar PDF" : "PDF provisional";
      bindReportFinalActions(w);
      const recordActions=$('reportRecordActions');
      if(recordActions){
        const fromHistory=state.reportOrigin==='history';
        recordActions.classList.toggle('hidden',!fromHistory);
        if(fromHistory){
          $('deleteCurrentRecord').textContent=w.isTreatmentGroup?'Eliminar este tratamiento':'Eliminar esta ficha';
          $('exportCurrentRecord').textContent=w.isTreatmentGroup?'Exportar tratamiento (JSON)':'Exportar ficha y recorrido (JSON)';
        }
      }
      const partsArea=$('reportTreatmentParts');
      if(partsArea){
        partsArea.classList.toggle('hidden',!w.isTreatmentGroup);
        if(w.isTreatmentGroup){
          partsArea.innerHTML='<summary>Fichas de parcelas y jornadas <span aria-hidden="true">⌄</span></summary>'+
            (w.partWorks||[]).map((part,i)=>`<button type="button" data-part-work="${i}" class="v98-part-link"><strong>${escapeHtml(part.parcel||'Sin nombre')}</strong><small>${escapeHtml(workHistoryDate(part))} · ${workHistoryStatus(part)}</small><span aria-hidden="true">›</span></button>`).join('');
          qsa('[data-part-work]').forEach(btn=>btn.onclick=()=>openReportForWork((w.partWorks||[])[Number(btn.dataset.partWork)],'history',null,w));
        }else partsArea.replaceChildren();
      }
      $('backToTreatmentGroup').classList.toggle('hidden',!state.reportParentGroup);
      $("reportTotal").textContent = fmtTime(reportWallMs(w));
      $("reportActive").textContent=fmtTime(reportEffectiveActiveMs(w));
      $("reportPause").textContent=fmtTime(reportStoppedMs(w));
      $("screen-report").classList.toggle("v982-pruning-report", isPruningWork(w));
      $("reportDistance").textContent = ((w.distanceM || 0)/1000).toFixed(2).replace(".", ",") + " km";
      $("reportRefills").textContent = String(w.refills || 0);
      const ws = windStats(w.windReadings || []);
      $("reportWind").textContent = shouldTrackWindForWork(w) ? (ws.latestReading ? formatWindReading(ws.latestReading) : "Pendiente") : "No aplica";

      renderReportSummary(w);
      const recoveredRoute = recoverRouteForReport(w);
      const hasMapData = workGeometries(w).length > 0 || pruningSegments(w).length > 0 || pruningZones(w).length > 0 || recoveredRoute.length > 1 || (w.events || []).some(e=>isValidRoutePoint(e)) || (w.incidents || []).some(i=>isValidRoutePoint(i)) || (w.windReadings || []).some(r=>r.status === "ok" && isValidRoutePoint(r));
      $("reportMapShell").classList.toggle("hidden", !hasMapData);
      $("reportMapShell").classList.remove("is-expanded");
      $("collapseReportMap").classList.add("hidden");
      $("expandReportMap").classList.remove("hidden");
      if(hasMapData){
        $("reportMap").classList.remove("hidden");
        waitForMapContainer("reportMap", () => renderReportMap(w));
      } else $("reportMap").classList.add("hidden");
    }catch(err){
      console.error("Error al generar resumen", err);
      $("reportContent").innerHTML = reportEmpty("No se pudo abrir el resumen. El trabajo queda guardado localmente para recuperarlo desde el historial.");
      $("reportMap").classList.add("hidden");
    }
  }

  function clearReportMapContainer(){
    const el = $("reportMap");
    if(state.maps.report){
      try{ state.maps.report.off(); state.maps.report.remove(); }
      catch(err){ console.warn("No se pudo destruir el mapa de informe", err); }
      state.maps.report = null;
    }
    ["reportImportedIncidents"].forEach(k => {
      if(state.layers[k]){ try{ state.layers[k].remove(); }catch(err){} state.layers[k] = null; }
    });
    if(el){
      el.innerHTML = "";
      try{ delete el._leaflet_id; }catch(err){ el._leaflet_id = null; }
    }
    return el;
  }

  function renderReportMap(w){
    const el=clearReportMapContainer();
    if(!el)return;
    el.classList.remove('hidden');
    if(!ensureLeaflet()){el.classList.add('hidden');return;}
    try{
      const map=L.map(el,{zoomControl:false,attributionControl:true,dragging:false,scrollWheelZoom:false,doubleClickZoom:false,boxZoom:false,keyboard:false,tap:false,preferCanvas:true});
      state.maps.report=map;
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',{maxZoom:22,maxNativeZoom:18,keepBuffer:4,attribution:'Tiles © Esri'}).addTo(map);
      const features=workGeometries(w);
      let areaBounds=null;
      for(const feature of features){
        const layer=L.geoJSON(feature,{style:{color:"#fff0af",weight:4,opacity:1,fill:false}}).addTo(map).bringToFront();
        const b=layer.getBounds();if(b.isValid())areaBounds=areaBounds?areaBounds.extend(b):b;
      }
      for(const [index,zone] of pruningZones(w).entries()){
        const layer = L.geoJSON(zone,{style:{color:"#b27325",weight:2,fillOpacity:.20}}).bindTooltip(`Superficie anterior ${index+1}`).addTo(map);
        const b = layer.getBounds();
        if(b.isValid()) areaBounds = areaBounds ? areaBounds.extend(b) : b;
      }
      for(const [index,segment] of pruningSegments(w).entries()){
        const layer = L.geoJSON(segment,{style:{color:"#f4bc4d",weight:3}}).bindTooltip(`Tramo podado ${index+1}`).addTo(map);
        const bounds = layer.getBounds();
        if(bounds.isValid()) areaBounds = areaBounds ? areaBounds.extend(bounds) : bounds;
      }
      // En historiales no mostrar incidencias importadas de otro conjunto de parcelas.
      if(!w.isTreatmentGroup && workUsesActiveLayers(w,features[0]))
        drawImportedIncidents(map,'reportImportedIncidents');
      let routeBounds=null;
      for(const section of routeSections(w)){
        const pts=section.filter(isValidRoutePoint).map(p=>[Number(p.lat),Number(p.lng)]);
        if(pts.length<2)continue;
        const line=L.polyline(pts,{color:'#1f7ed0',weight:4,opacity:.95}).addTo(map);
        const rb=line.getBounds();
        if(rb.isValid())routeBounds=routeBounds?routeBounds.extend(rb):rb;
      }
      for(const ev of (w.events||[]))if(isValidRoutePoint(ev))
        L.circleMarker([Number(ev.lat),Number(ev.lng)],{radius:6,color:'#fff',weight:2,fillColor:String(ev.type||'').includes('Fin')?'#a8483a':ev.type==='Comienzo'?'#2f7d44':'#c47b32',fillOpacity:1}).addTo(map);
      for(const inc of (w.incidents||[]))if(isValidRoutePoint(inc))
        L.circleMarker([Number(inc.lat),Number(inc.lng)],{radius:6,color:'#fff',weight:2,fillColor:getIncidentColor(inc.type),fillOpacity:1}).addTo(map);
      if(shouldTrackWindForWork(w))drawWindArrows(map,w.windReadings||[],'reportWindArrows');
      // No alejar hasta el mundo entero por una lectura GPS anómala.
      let bounds=areaBounds;
      if(routeBounds?.isValid()){
        if(!bounds)bounds=routeBounds;
        else{
          const center=bounds.getCenter(), rcenter=routeBounds.getCenter();
          if(center.distanceTo(rcenter)<2500)bounds=bounds.extend(routeBounds);
        }
      }
      stabilizeMap(map,bounds?.isValid()?bounds:null,[12,12]);
    }catch(err){
      console.error('Error mapa de informe',err);clearReportMapContainer();el.classList.add('hidden');
      const msg=document.createElement('div');msg.className='report-warning';
      msg.textContent='Mapa no disponible: faltan datos geográficos o no se pudo dibujar el recorrido. La ficha permanece guardada.';
      $('reportContent').prepend(msg);
    }
  }

  function reportWarning(w){
    const gps = w.gpsStats || {};
    const notices=reportGeoWarning(w);
    let geoNotices=notices.length?`<div class="report-warning"><strong>Fiabilidad geográfica:</strong> ${escapeHtml(notices.join(" "))}</div>`:"";
    const routePoints = recoverRouteForReport(w);
    let out = "";
    for(const gap of (w.technicalInterruptions||[]))out+=`<div class="report-warning">Interrupción técnica: ${fmtTime(gap.end-gap.start)} · trabajo sin GPS: ${fmtTime(gap.workedMs)}</div>`;
    if(w.interruptionPending)out+=`<div class="report-warning">Interrupción técnica pendiente de confirmar. El intervalo no cuenta como trabajo ni pausa hasta confirmarlo. Al retomar, indica el tiempo trabajado.</div>`;
    if((w.distanceM || 0) > 20 && routePoints.length < 2){
      out += `<div class="report-warning"><strong>Ruta no disponible:</strong> hay distancia registrada, pero no hay puntos GPS suficientes para dibujar el recorrido.</div>`;
    } else if(w.routeRebuiltFromOriginal){
      out += `<div class="report-warning"><strong>Ruta reconstruida:</strong> el recorrido se recuperó desde puntos GPS originales porque la ruta depurada no estaba disponible.</div>`;
    }
    if(!notices.length && workIsCompleted(w) && (w.forcedStart || gps.discarded > 0 || (gps.worst && gps.worst > 20))){
      out += `<div class="report-warning"><strong>Advertencia GPS:</strong> el trazado debe interpretarse como aproximado en algunos tramos. Se conservaron los puntos originales y se generó una ruta depurada para visualización e informe.</div>`;
    }
    return geoNotices+out;
  }

  function renderReportSummary(w){
    if(w.isTreatmentGroup){
      const works=w.partWorks||[];
      const parcels=[...new Set(works.map(x=>x.parcel))];
      const ws=windStats(w.windReadings||[]);
      $('reportContent').innerHTML=`<div class="scroll-box report-visual report-visual-complete">
        ${reportWarning(w)}
        <div class="report-section-title">${escapeHtml(treatmentCaption(w))}</div>
        <div class="report-grid">
          ${reportKpi('Estado',workIsCompleted(w)?'Completado':'Con parcelas pendientes')}
          ${reportKpi('Fichas individuales',String(works.length))}
          ${reportKpi('Parcelas',String(parcels.length))}
          ${reportKpi('Tiempo activo',fmtTime(reportEffectiveActiveMs(w)))}
          ${reportKpi('Tiempo parado',fmtTime(reportStoppedMs(w)))}
          ${reportKpi('Distancia',((Number(w.distanceM)||0)/1000).toFixed(2).replace('.',',')+' km')}
          ${reportKpi('Recargas',String(w.refills||0))}
          ${reportKpi('Viento medio',ws.avg==null?'Sin datos':formatWind(ws.avg))}
        </div>
        <div class="report-section-title">Parcelas y jornadas del tratamiento</div>
        <div class="report-list">${works.map(part=>`<div><span>${escapeHtml(part.parcel||'Sin nombre')} · ${escapeHtml(workHistoryDate(part))} · ${workIsCompleted(part)?'Completado':'Pendiente'} · ${(part.pointsClean||[]).length} puntos</span><strong>${((part.distanceM||0)/1000).toFixed(2).replace('.',',')} km</strong></div>`).join('')}</div>
        <p class="report-sub">Cada parcela conserva su ficha independiente. El croquis conjunto representa los límites históricos disponibles y mantiene separados los recorridos GPS. Para retomar un pendiente, abre su ficha individual desde el historial.</p>
        ${renderWorkJornadas(w)}
        <div class="report-section-title">Incidencias del tratamiento</div>
        <div class="report-list">${(w.incidents||[]).map(inc=>`<div><span>${escapeHtml(inc.type||'Incidencia')} · ${escapeHtml(inc.parcel||'—')}</span><strong>${escapeHtml(inc.status||'—')}</strong></div>`).join('')||reportEmpty('Sin incidencias registradas.')}</div>
      </div>`;
      return;
    }
    if(isPruningWork(w)){
      const days = pruningWorkDays(w);
      $("reportContent").innerHTML = `<div class="scroll-box report-visual report-visual-complete">
        <div class="report-section-title">Jornadas de poda</div>
        <p class="report-sub pruning-day-count">${days.length} ${days.length === 1 ? "jornada registrada" : "jornadas registradas"}</p>
        ${days.length ? `<ul class="pruning-work-days">${days.map(date=>
          `<li><time datetime="${date}">${escapeHtml(formatDayDate(new Date(`${date}T12:00:00`)))}</time></li>`
        ).join("")}</ul>` : reportEmpty("Todavía no hay jornadas de poda registradas.")}
        ${reportWarning(w)}
      </div>`;
      return;
    }
    ensureTimeline(w);
    const workDays = workJornadas(w);
    const day = workDays[0] || w.day || {};
    const operators = workOperators(w);
    const ws = windStats(w.windReadings || []);
    const completed = workIsCompleted(w);
    const status = completed ? "Finalizado" : "Pendiente de terminar";
    const treatmentLabel=treatmentCaption(w);
    const avg = reportAverageSpeed(w);
    const started = dateTimeLabelFromMs(w.startedAt);
    const finished = w.finishedAt ? dateTimeLabelFromMs(w.finishedAt) : "—";
    const clock = reportClock(w);
    const tl = workTimeline(w, clock, {includeOpen:true});
    const segments = tl.segments.length ? tl.segments : (w.segments || []);
    const stops = tl.stops.length ? tl.stops : (w.stopLog || []);
    const gps = w.gpsStats || {};
    const cal = w.gpsCalibration || {};
    const avgAcc = gps.count ? (gps.sum / gps.count) : null;
    const observations = (day.notes || w.notes || "").trim ? String(day.notes || w.notes || "").trim() : "";

    const segmentRows = segments.map((seg, i) => {
      const end = seg.endAt ? dateTimeLabelIfAvailable(seg.endAt) : (w.status === "trabajando" ? "en curso" : "—");
      const ms = Math.max(0, Number(seg.activeMs) || 0);
      const reason = seg.closeReason ? ` · cierre: ${escapeHtml(seg.closeReason)}` : "";
      return `<div><span>Tramo ${i+1}: ${escapeHtml(dateTimeLabelIfAvailable(seg.startAt))} → ${escapeHtml(end)}${reason}</span><strong>${fmtTime(ms)}</strong></div>`;
    }).join("");

    const stopRows = stops.map((stop, i) => {
      const duration = stop.excludedFromStoppedTime ? "No computa" : (stop.resumedAt ? fmtTime(stop.stoppedMs || 0) : (w.status === "parado" ? fmtTime(Math.max(0, clock - (toMs(stop.at) || clock))) : "—"));
      const resume = stop.resumedAt ? ` · continúa ${escapeHtml(dateTimeLabelIfAvailable(stop.resumedAt))}` : "";
      return `<div><span>${stop.technicalInterruption || /interrupci[oó]n/i.test(stop.reason||"") ? "Interrupción técnica" : "Parada"} ${i+1}: ${escapeHtml(dateTimeLabelIfAvailable(stop.at))} · ${escapeHtml(stop.reason || "—")}${resume}</span><strong>${duration}</strong></div>`;
    }).join("");

    const eventRows = (w.events || []).map(ev => `<div class="report-event"><strong>${escapeHtml(/interrupci[oó]n/i.test(ev.label||"")?"Interrupción técnica":ev.type || "Evento")}</strong><span>${escapeHtml(ev.timeLabel || timeLabelHMS(eventMs(ev)))} · ${escapeHtml(ev.label || "—")}</span><small>GPS ${formatMeters(ev.accuracy)}${ev.notes ? " · " + escapeHtml(ev.notes) : ""}</small></div>`).join("");

    const incidentRows = (w.incidents || []).map(i => `<div class="report-event"><strong>${escapeHtml(i.type || "Incidencia")}</strong><span>${escapeHtml(i.timeLabel || "—")} · ${escapeHtml(i.status || "—")}</span><small>GPS ${formatMeters(i.accuracy)}${i.gpsMissing ? " · Sin coordenada" : ""}${i.notes ? " · " + escapeHtml(i.notes) : ""}</small>${safePhoto99(i.photo) ? `<img class="incident-thumb" src="${safePhoto99(i.photo)}" alt="Foto incidencia" />` : ""}</div>`).join("");

    const windRows = (w.windReadings || []).map(r => {
      if(r.status === "error"){
        return `<div class="report-event"><strong>Sin dato automático</strong><span>${escapeHtml(r.timeLabel || "—")}</span><small>${escapeHtml(r.error || "No se pudo consultar la fuente meteorológica.")} · Fuente: ${escapeHtml(r.source || WIND_SOURCE_NAME)}</small></div>`;
      }
      return `<div class="report-event"><strong>${escapeHtml(formatWindReading(r))}</strong><span>${escapeHtml(r.timeLabel || "—")}${r.weatherTime ? " · dato " + escapeHtml(r.weatherTime) : ""}</span><small>Automático cada 30 min · Fuente: ${escapeHtml(r.source || WIND_SOURCE_NAME)} · Ubicación: ${escapeHtml(r.coordinateSource || "—")}</small></div>`;
    }).join("");

    const windBlock = shouldTrackWindForWork(w)
      ? `<div class="report-section-title">Viento durante la aplicación</div>
         ${ws.max !== null && ws.max > 4.5 ? `<div class="report-warning"><strong>Alerta de viento (${windAlertLevel(ws.max) === "red" ? "roja" : "ámbar"}):</strong> máximo modelizado ${formatWind(ws.max)}. Comprobar condiciones locales y las instrucciones del producto.</div>` : ""}
         ${ws.failed ? `<div class="report-warning"><strong>Intervalos sin dato:</strong> ${ws.failed} consulta(s) automática(s) no pudieron obtener viento por falta de conexión, coordenadas o respuesta válida.</div>` : ""}
         <div class="report-grid">
           ${reportKpi("Último", ws.latestReading ? formatWindReading(ws.latestReading) : "—")}
           ${reportKpi("Media", ws.avg === null ? "—" : formatWind(ws.avg))}
           ${reportKpi("Máximo", ws.max === null ? "—" : formatWind(ws.max))}
           ${reportKpi("Registros válidos", String(ws.count))}
           ${reportKpi("Fuente", WIND_SOURCE_NAME)}
           ${reportKpi("Modo", "Automático cada 30 min")}
         </div><p class="report-sub">Código orientativo: verde hasta 4,5 km/h, ámbar más de 4,5 hasta 9 km/h, rojo por encima de 9 km/h. Fuente meteorológica modelizada, no medición directa.</p>
         <div class="report-section-title">Registros automáticos de viento</div>
         <div class="report-list">${windRows || reportEmpty("Sin registros automáticos todavía. La app consultará el viento al iniciar y después cada 30 minutos mientras el tratamiento fitosanitario esté activo.")}</div>`
      : `<div class="report-section-title">Viento</div>${reportEmpty("No aplicable: el viento solo se registra en trabajos de aplicación de fitosanitarios.")}`;

    $("reportContent").innerHTML = `
      <div class="scroll-box report-visual report-visual-complete">
        ${reportWarning(w)}

        <div class="report-section-title">Datos del trabajo</div>
        <div class="report-grid">
          ${reportKpi("Parcela", w.parcel || "—")}
          ${treatmentLabel ? reportKpi('Tratamiento',treatmentLabel):''}
          ${reportKpi("Labor", w.type || "—")}
          ${reportKpi("Estado", status)}
          ${reportKpi("Fecha", dateLabelDMY(reportDateSource(w)))}
          ${reportKpi("Inicio", started)}
          ${reportKpi("Fin", finished)}
        </div>

        <div class="report-section-title">Jornada</div>
        <div class="report-list">
          <div><span>${operators.length > 1 ? "Operarios" : "Operario"}</span><strong>${escapeHtml(operators.join(", ") || "—")}</strong></div>
          ${workDays.length > 1 ? "" : `<div><span>Tractor</span><strong>${escapeHtml(day.tractor || "—")}</strong></div>
          <div><span>Atomizador / cisterna</span><strong>${escapeHtml(day.sprayer || "—")}</strong></div>
          <div><span>Observaciones de jornada</span><strong>${escapeHtml(observations || "Sin observaciones registradas.")}</strong></div>`}
        </div>
        ${renderWorkJornadas(w,workDays)}

        <div class="report-section-title">Tiempos y recorrido</div>
        <div class="report-grid">
          ${reportKpi("Tiempo activo", fmtTime(reportEffectiveActiveMs(w)))}
          ${reportKpi("Tiempo parado", fmtTime(reportStoppedMs(w)))}
          ${reportKpi("Total transcurrido", fmtTime(reportWallMs(w)))}
          ${reportKpi("Distancia", ((w.distanceM || 0)/1000).toFixed(2).replace(".", ",") + " km")}
          ${reportKpi("Recargas", String(w.refills || 0))}
          ${reportKpi("Paradas", String(stops.filter(st=>!st.excludedFromStoppedTime && !st.technicalInterruption && !/interrupci[oó]n|reapertura/i.test(st.reason||"")).length || w.stops || 0))}
          ${reportKpi("Incidencias", String((w.incidents || []).length))}
          ${reportKpi("Velocidad GPS media", avg === null ? "—" : avg.toFixed(1).replace(".", ",") + " km/h")}
        </div>

        <div class="report-section-title">Desglose por día</div>
        <div class="report-list">${dailyWorkBreakdown(w).map(d=>`<div><span>${escapeHtml(dateLabelDMY(d.date))} · ${d.segments} tramos</span><strong>${fmtTime(d.activeMs)} activos · ${fmtTime(d.stoppedMs)} parados</strong></div>`).join("") || reportEmpty("Sin tramos de trabajo registrados.")}</div>
        ${w.suspensionDetected ? `<p class="report-sub">Se detectaron interrupciones del navegador. Los intervalos sin GPS no se suman al tiempo efectivo.</p>` : ""}

        <div class="report-section-title">Tramos de trabajo</div>
        <div class="report-list">${segmentRows || reportEmpty("Sin tramos registrados todavía.")}</div>

        <div class="report-section-title">Paradas registradas</div>
        <div class="report-list">${stopRows || reportEmpty("Sin paradas intermedias registradas.")}</div>

        <div class="report-section-title">GPS y ruta</div>
        <div class="report-grid">
          ${reportKpi("Ruta GPS disponible", routeAvailable(w) ? "Sí" : "No")}
          ${reportKpi("Precisión media GPS", averageGpsAccuracyText(w))}
          ${reportKpi("Calibración", cal.quality || "—")}
          ${reportKpi("Mejor previa", formatMeters(cal.best))}
          ${reportKpi("Media previa", formatMeters(cal.avg))}
          ${reportKpi("Peor trabajo", formatMeters(gps.worst))}
          ${reportKpi("Puntos originales", String((w.pointsOriginal || []).length))}
          ${reportKpi("Ruta depurada", String((w.pointsClean || []).length))}
          ${reportKpi("Dudosos", String(gps.doubtful || 0))}
          ${reportKpi("Descartados", String(gps.discarded || 0))}
        </div>

        ${windBlock}

        <div class="report-section-title">Eventos relevantes</div>
        <div class="report-list">${eventRows || reportEmpty("Sin eventos registrados todavía.")}</div>

        <div class="report-section-title">Incidencias</div>
        <div class="report-list">${incidentRows || reportEmpty("Sin incidencias registradas.")}</div>
      </div>`;
  }

  function renderReportWork(w){
    ensureTimeline(w);
    const avg = reportAverageSpeed(w);
    const started = dateTimeLabelFromMs(w.startedAt);
    const finished = w.finishedAt ? dateTimeLabelFromMs(w.finishedAt) : "—";
    const clock = reportClock(w);
    const tl = workTimeline(w, clock, {includeOpen:true});
    const segments = tl.segments.length ? tl.segments : (w.segments || []);
    const stops = tl.stops.length ? tl.stops : (w.stopLog || []);
    const segmentRows = segments.map((seg, i) => {
      const end = seg.endAt ? dateTimeLabelIfAvailable(seg.endAt) : (w.status === "trabajando" ? "en curso" : "—");
      const ms = Math.max(0, Number(seg.activeMs) || 0);
      const reason = seg.closeReason ? ` · cierre: ${escapeHtml(seg.closeReason)}` : "";
      return `<div><span>Tramo ${i+1}: ${escapeHtml(dateTimeLabelIfAvailable(seg.startAt))} → ${escapeHtml(end)}${reason}</span><strong>${fmtTime(ms)}</strong></div>`;
    }).join("");
    const stopRows = stops.map((stop, i) => {
      const duration = stop.excludedFromStoppedTime ? "No computa" : (stop.resumedAt ? fmtTime(stop.stoppedMs || 0) : (w.status === "parado" ? fmtTime(Math.max(0, clock - (toMs(stop.at) || clock))) : "—"));
      const resume = stop.resumedAt ? ` · continúa ${escapeHtml(dateTimeLabelIfAvailable(stop.resumedAt))}` : "";
      return `<div><span>${stop.technicalInterruption || /interrupci[oó]n/i.test(stop.reason||"") ? "Interrupción técnica" : "Parada"} ${i+1}: ${escapeHtml(dateTimeLabelIfAvailable(stop.at))} · ${escapeHtml(stop.reason || "—")}${resume}</span><strong>${duration}</strong></div>`;
    }).join("");
    $("reportContent").innerHTML = `
      <div class="scroll-box report-visual">
        ${!workIsCompleted(w) ? `<div class="report-warning"><strong>Trabajo no finalizado:</strong> para un informe definitivo pulsa Parada → Fin de tratamiento. Este resumen no suma tiempo posterior al último registro guardado.</div>` : ""}
        <div class="report-section-title">Tiempos y recorrido</div>
        <div class="report-grid">
          ${reportKpi("Tiempo activo", fmtTime(reportEffectiveActiveMs(w)))}
          ${reportKpi("Total transcurrido", fmtTime(reportWallMs(w)))}
          ${reportKpi("Tiempo parado", fmtTime(reportStoppedMs(w)))}
          ${reportKpi("Velocidad GPS media", avg === null ? "—" : avg.toFixed(1).replace(".", ",") + " km/h")}
          ${reportKpi("Distancia", ((w.distanceM || 0)/1000).toFixed(2).replace(".", ",") + " km")}
          ${reportKpi("Paradas", String(stops.filter(st=>!st.excludedFromStoppedTime && !st.technicalInterruption && !/interrupci[oó]n|reapertura/i.test(st.reason||"")).length || w.stops || 0))}
          ${reportKpi("Recargas", String(w.refills || 0))}
          ${reportKpi("Incidencias", String((w.incidents || []).length))}
        </div>
        <div class="report-section-title">Inicio y fin</div>
        <div class="report-list">
          <div><span>Hora de inicio</span><strong>${escapeHtml(started)}</strong></div>
          <div><span>Hora de fin</span><strong>${escapeHtml(finished)}</strong></div>
        </div>
        <div class="report-section-title">Tramos de trabajo entre paradas</div>
        <div class="report-list">${segmentRows || reportEmpty("Sin tramos registrados todavía.")}</div>
        <div class="report-section-title">Paradas registradas</div>
        <div class="report-list">${stopRows || reportEmpty("Sin paradas intermedias registradas.")}</div>
      </div>`;
  }

  function renderReportEvents(w){
    const events = w.events || [];
    const rows = events.map(ev => `<div class="report-event"><strong>${escapeHtml(ev.type)}</strong><span>${escapeHtml(ev.timeLabel || "—")} · ${escapeHtml(ev.label || "—")}</span><small>GPS ${formatMeters(ev.accuracy)}${ev.notes ? " · " + escapeHtml(ev.notes) : ""}</small></div>`).join("");
    $("reportContent").innerHTML = `<div class="scroll-box report-visual"><div class="report-section-title">Eventos del trabajo</div>${rows || reportEmpty("Sin eventos registrados todavía.")}</div>`;
  }

  function renderReportIncidents(w){
    const incidents = w.incidents || [];
    const rows = incidents.map(i => `<div class="report-event"><strong>${escapeHtml(i.type)}</strong><span>${escapeHtml(i.timeLabel || "—")} · ${escapeHtml(i.status || "—")}</span><small>GPS ${formatMeters(i.accuracy)}${i.gpsMissing ? " · Sin coordenada" : ""}${i.notes ? " · " + escapeHtml(i.notes) : ""}</small>${safePhoto99(i.photo) ? `<img class="incident-thumb" src="${safePhoto99(i.photo)}" alt="Foto incidencia" />` : ""}</div>`).join("");
    $("reportContent").innerHTML = `<div class="scroll-box report-visual"><div class="report-section-title">Incidencias</div>${rows || reportEmpty("Sin incidencias registradas.")}</div>`;
  }

  function renderReportGps(w){
    const cal = w.gpsCalibration || {};
    const gps = w.gpsStats || {};
    const avgAcc = gps.count ? (gps.sum / gps.count) : null;
    $("reportContent").innerHTML = `
      <div class="scroll-box report-visual">
        ${workIsCompleted(w) ? reportWarning(w) : ""}
        <div class="report-section-title">Calidad GPS</div>
        <div class="report-grid">
          ${reportKpi("Calibración", cal.quality || "—")}
          ${reportKpi("Mejor previa", formatMeters(cal.best))}
          ${reportKpi("Media previa", formatMeters(cal.avg))}
          ${reportKpi("Inicio forzado", w.forcedStart ? "Sí" : "No")}
          ${reportKpi("Media trabajo", formatMeters(avgAcc))}
          ${reportKpi("Peor trabajo", formatMeters(gps.worst))}
          ${reportKpi("Puntos originales", String((w.pointsOriginal || []).length))}
          ${reportKpi("Ruta depurada", String((w.pointsClean || []).length))}
          ${reportKpi("Dudosos", String(gps.doubtful || 0))}
          ${reportKpi("Descartados", String(gps.discarded || 0))}
        </div>
      </div>`;
  }

  function renderReportWind(w){
    if(!shouldTrackWindForWork(w)){
      $("reportContent").innerHTML = `
        <div class="scroll-box report-visual">
          <div class="report-section-title">Viento</div>
          ${reportEmpty("No aplicable: el viento solo se registra en trabajos de aplicación de fitosanitarios.")}
        </div>`;
      return;
    }
    const readings = w.windReadings || [];
    const ws = windStats(readings);
    const validRows = readings.map(r => {
      if(r.status === "error"){
        return `<div class="report-event"><strong>Sin dato automático</strong><span>${escapeHtml(r.timeLabel || "—")}</span><small>${escapeHtml(r.error || "No se pudo consultar la fuente meteorológica.")} · Fuente: ${escapeHtml(r.source || WIND_SOURCE_NAME)}</small></div>`;
      }
      return `<div class="report-event"><strong>${escapeHtml(formatWindReading(r))}</strong><span>${escapeHtml(r.timeLabel || "—")}${r.weatherTime ? " · dato " + escapeHtml(r.weatherTime) : ""}</span><small>Automático cada 30 min · Fuente: ${escapeHtml(r.source || WIND_SOURCE_NAME)} · Ubicación: ${escapeHtml(r.coordinateSource || "—")}</small></div>`;
    }).join("");
    const warning = ws.max !== null && ws.max >= 20 ? `<div class="report-warning"><strong>Aviso viento:</strong> se registró un valor máximo de ${formatWind(ws.max)}. Revisar idoneidad de aplicación según criterio técnico y normativa aplicable.</div>` : "";
    const failed = ws.failed ? `<div class="report-warning"><strong>Intervalos sin dato:</strong> ${ws.failed} consulta(s) automática(s) no pudieron obtener viento por falta de conexión, coordenadas o respuesta válida.</div>` : "";
    $("reportContent").innerHTML = `
      <div class="scroll-box report-visual">
        ${warning}
        ${failed}
        <div class="report-section-title">Viento durante la aplicación</div>
        <div class="report-grid">
          ${reportKpi("Último", ws.latestReading ? formatWindReading(ws.latestReading) : "—")}
          ${reportKpi("Media", ws.avg === null ? "—" : formatWind(ws.avg))}
          ${reportKpi("Máximo", ws.max === null ? "—" : formatWind(ws.max))}
          ${reportKpi("Registros válidos", String(ws.count))}
          ${reportKpi("Fuente", WIND_SOURCE_NAME)}
          ${reportKpi("Modo", "Automático cada 30 min")}
        </div>
        <div class="report-section-title">Registros automáticos</div>
        ${validRows || reportEmpty("Sin registros automáticos todavía. La app consultará el viento al iniciar y después cada 30 minutos mientras el tratamiento fitosanitario esté activo.")}
      </div>`;
  }

  function renderReportExport(w){
    $("reportContent").innerHTML = `
      <div class="scroll-box export-grid report-visual">
        <button class="btn primary full" id="shareReport">Compartir resumen</button>
        <button class="btn ghost full" id="downloadJson">Exportar JSON completo</button>
        <button class="btn ghost full" id="downloadCsv">Exportar CSV eventos</button>
        <button class="btn ghost full" id="downloadWindCsv">Exportar CSV viento</button>
        <button class="btn ghost full" id="downloadGeojson">Exportar ruta GeoJSON</button>
        <button class="btn ghost full" id="downloadGpx">Exportar ruta GPX</button>
        <button class="btn ghost full" id="downloadKml">Exportar ruta KML</button>
        <button class="btn ghost full" id="printReport">Imprimir / Guardar PDF</button>
        <p>Los archivos se generan localmente desde este dispositivo.</p>
      </div>`;
    $("shareReport").onclick = () => shareReportSummary(w);
    $("downloadJson").onclick = () => downloadBlob(safeFilename(w, "trabajo", "json"), JSON.stringify(w, null, 2), "application/json");
    $("downloadCsv").onclick = () => exportEventsCsv(w);
    $("downloadWindCsv").onclick = () => exportWindCsv(w);
    $("downloadGeojson").onclick = () => exportRouteGeoJSON(w);
    $("downloadGpx").onclick = () => exportRouteGPX(w);
    $("downloadKml").onclick = () => exportRouteKML(w);
    $("printReport").onclick = () => printReportPdf(w);
  }

  function safeFilename(w, base, ext){
    const name = `${base}_${w.parcel || "parcela"}_${w.startedAt ? new Date(w.startedAt).toISOString().slice(0,10) : todayIso()}`
      .toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return `${name}.${ext}`;
  }

  function downloadBlob(filename, text, type){
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], {type}));
    a.download = filename;
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
  }
  function exportEventsCsv(w){
    const header = "hora,tipo,punto,gps,observacion\n";
    const rows = (w.events || []).map(e => [e.timeLabel,e.type,e.label,formatMeters(e.accuracy),e.notes].map(v => `"${String(v||"").replaceAll('"','""')}"`).join(",")).join("\n");
    downloadBlob(safeFilename(w, "eventos", "csv"), header + rows, "text/csv");
  }

  function exportWindCsv(w){
    const header = "hora,fecha_iso,velocidad_kmh,direccion_grados,direccion_texto,racha_kmh,fuente,estado,ubicacion,error\n";
    const rows = (w.windReadings || []).map(r => [
      r.timeLabel,
      r.at,
      r.kmh,
      r.directionDeg,
      r.directionText || windDirectionText(r.directionDeg),
      r.gustKmh,
      r.source || WIND_SOURCE_NAME,
      r.status || "ok",
      r.coordinateSource || "",
      r.error || ""
    ].map(v => `"${String(v ?? "").replaceAll('"','""')}"`).join(",")).join("\n");
    downloadBlob(safeFilename(w, "viento", "csv"), header + rows, "text/csv");
  }

  function exportRouteGeoJSON(w){
    const gj = {
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        properties: { parcela: w.parcel, trabajo: w.type, inicio: w.startedAt, fin: w.finishedAt, version: VERSION },
        geometry: { type: "MultiLineString", coordinates: routeSections(w).filter(a=>a.length>1).map(a=>a.map(p=>[p.lng,p.lat])) }
      }]
    };
    downloadBlob(safeFilename(w, "ruta", "geojson"), JSON.stringify(gj, null, 2), "application/geo+json");
  }

  function exportRouteGPX(w){
    const pts = routeSections(w).map(a=>`<trkseg>${a.map(p=>`<trkpt lat="${p.lat}" lon="${p.lng}">${toMs(p.time)?`<time>${new Date(toMs(p.time)).toISOString()}</time>`:""}</trkpt>`).join("")}</trkseg>`).join("");
    const gpx = `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Pazo Baion GPS"><trk><name>${escapeXml(w.parcel)} - ${escapeXml(w.type)}</name>${pts}</trk></gpx>`;
    downloadBlob(safeFilename(w, "ruta", "gpx"), gpx, "application/gpx+xml");
  }

  function exportRouteKML(w){
    const coords = routeSections(w).filter(a=>a.length>1).map(a=>`<LineString><coordinates>${a.map(p=>`${p.lng},${p.lat},0`).join(" ")}</coordinates></LineString>`).join("");
    const kml = `<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>${escapeXml(w.parcel)} - ${escapeXml(w.type)}</name><MultiGeometry>${coords}</MultiGeometry></Placemark></Document></kml>`;
    downloadBlob(safeFilename(w, "ruta", "kml"), kml, "application/vnd.google-earth.kml+xml");
  }

  function escapeXml(s){
    return String(s ?? "").replace(/[<>&"']/g, c => ({"<":"&lt;",">":"&gt;","&":"&amp;","\"":"&quot;","'":"&apos;"}[c]));
  }

  function pad2(n){
    return String(n).padStart(2,"0");
  }

  function dateLabelDMY(value){
    const ms = toMs(value);
    if(!ms) return "—";
    const d = new Date(ms);
    if(isNaN(d.getTime())) return "—";
    return `${pad2(d.getDate())}/${pad2(d.getMonth()+1)}/${d.getFullYear()}`;
  }

  function timeLabelHMS(value){
    const ms = toMs(value);
    if(!ms) return "—";
    const d = new Date(ms);
    if(isNaN(d.getTime())) return "—";
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }

  function reportDateSource(w){
    return toMs(w?.startedAt) || toMs(w?.finishedAt) || toMs(w?.finalSnapshot?.startedAt) || toMs(w?.createdAt) || lastKnownWorkAt(w);
  }

  function eventByName(w, part){
    const needle = String(part || "").toLowerCase();
    return (w?.events || []).find(ev => String(ev.type || "").toLowerCase().includes(needle)) || null;
  }

  function routeAvailable(w){
    return recoverRouteForReport(w).length > 1;
  }

  function averageGpsAccuracyText(w){
    const gps = w?.gpsStats || {};
    const avg = gps.count ? (gps.sum / gps.count) : null;
    return avg === null || !isFinite(avg) ? "no consta" : formatMeters(avg);
  }

  function gpsWarningsTextList(w){
    const gps = w?.gpsStats || {};
    const out = (w?.technicalInterruptions||[]).map(g=>`Interrupción técnica: ${fmtTime(g.end-g.start)}; trabajo sin GPS: ${fmtTime(g.workedMs)}`);
    if(w?.interruptionPending)out.push("Interrupción técnica pendiente de confirmar");
    if((w?.distanceM || 0) > 20 && recoverRouteForReport(w).length < 2) out.push("distancia registrada sin puntos GPS suficientes para dibujar recorrido");
    if(w?.routeRebuiltFromOriginal) out.push("ruta reconstruida desde puntos GPS originales");
    if(w?.routeRebuiltFromEvents) out.push("ruta reconstruida desde eventos GPS");
    if(w?.forcedStart) out.push("inicio forzado con precisión GPS insuficiente o sin calibración completa");
    if((gps.discarded || 0) > 0) out.push(`${gps.discarded} puntos GPS descartados`);
    if(gps.worst && gps.worst > 15) out.push(`precisión GPS peor registrada ${formatMeters(gps.worst)}`);
    return out;
  }

  function shareWindText(w){
    if(!shouldTrackWindForWork(w)) return "- No aplicable: trabajo no fitosanitario";
    const readings = w?.windReadings || [];
    if(!readings.length) return "- Sin datos automáticos disponibles";
    const ws = windStats(readings);
    if(!ws.latestReading){
      const failed = ws.failed ? ` (${ws.failed} consulta(s) automática(s) sin dato)` : "";
      return `- Sin datos automáticos válidos${failed}`;
    }
    const lines = [
      `- Registros automáticos válidos: ${ws.count}`,
      `- Último registro: ${formatWindReading(ws.latestReading)}${ws.latestReading?.timeLabel ? ` (${ws.latestReading.timeLabel})` : ""}`,
      `- Fuente: ${ws.latestReading.source || WIND_SOURCE_NAME}`
    ];
    if(ws.failed) lines.push(`- Consultas sin dato: ${ws.failed}`);
    return lines.join("\n");
  }

  function buildShareSummaryText(w){
    const work = normalizeWorkForReport(w, state.reportOrigin || "work") || w || {};
    const beginEvent = eventByName(work, "comienzo");
    const endEvent = eventByName(work, "fin");
    const startMs = toMs(work.startedAt) || eventMs(beginEvent) || toMs(work.finalSnapshot?.startedAt);
    const endMs = toMs(work.finishedAt) || eventMs(endEvent) || toMs(work.finalSnapshot?.finishedAt);
    const stopCount = (work.stopLog || []).filter(st=>!st.excludedFromStoppedTime&&!/interrupci[oó]n|reapertura/i.test(st.reason||"")).length || work.stops || 0;
    const gpsWarnings = gpsWarningsTextList(work);
    const observations = (work.day && work.day.notes) ? String(work.day.notes).trim() : "";
    const lines = [
      "PAZO BAION GPS - RESUMEN DE TRABAJO",
      "",
      `Estado: ${workIsCompleted(work) ? "Informe definitivo" : "Resumen provisional"}`,
      `Parcela: ${work.parcel || "—"}`,
      ...(treatmentCaption(work)?[`Tratamiento: ${treatmentCaption(work)}`]:[]),
      `Trabajo: ${work.type || "—"}`,
      ...(isPruningWork(work) ? [`Marcado de poda: ${pruningSummary(work)}`] : []),
      `Fecha: ${dateLabelDMY(reportDateSource(work))}`,
      "",
      "TIEMPOS",
      `- Inicio: ${timeLabelHMS(startMs)}`,
      `- Fin: ${timeLabelHMS(endMs)}`,
      `- Tiempo activo: ${fmtTime(reportEffectiveActiveMs(work))}`,
      `- Tiempo parado: ${fmtTime(reportStoppedMs(work))}`,
      `- Tiempo total transcurrido: ${fmtTime(reportWallMs(work))}`,
      "",
      "RECORRIDO Y TRABAJO",
      `- Distancia: ${((work.distanceM || 0)/1000).toFixed(2).replace(".", ",")} km`,
      `- Recargas: ${work.refills || 0}`,
      `- Incidencias: ${(work.incidents || []).length}`,
      `- Paradas: ${stopCount}`,
      "",
      "GPS Y RUTA",
      `- Ruta GPS disponible: ${routeAvailable(work) ? "sí" : "no"}`,
      `- Precisión media GPS: ${averageGpsAccuracyText(work)}`,
      ...(gpsWarnings.length ? [`- Advertencias GPS: ${gpsWarnings.join("; ")}`] : []),
      "",
      "VIENTO",
      shareWindText(work),
      "",
      "EVENTOS RELEVANTES",
      `- Comienzo del trabajo: ${timeLabelHMS(eventMs(beginEvent) || startMs)}`,
      `- Fin del trabajo: ${timeLabelHMS(eventMs(endEvent) || endMs)}`,
      "",
      "OBSERVACIONES",
      `- ${observations || "Sin observaciones registradas."}`,
      "",
      "Generado localmente desde Pazo Baión GPS."
    ];
    return lines.join("\n");
  }

  function featureCoordinatePairs(feature){
    const out = [];
    const walk = (coords) => {
      if(!Array.isArray(coords)) return;
      if(coords.length >= 2 && isFinite(Number(coords[0])) && isFinite(Number(coords[1]))){
        out.push({lng:Number(coords[0]), lat:Number(coords[1])});
      } else coords.forEach(walk);
    };
    walk(feature?.geometry?.coordinates);
    return out;
  }

  function routeSvgForPrint(w){
    const routeParts=routeSections(w);
    const route = routeParts.flat().filter(isValidRoutePoint);
    const pruning = isPruningWork(w);
    const parcelPts = featureCoordinatePairs(w?.parcelFeature || (!pruning && resolveWorkParcel(w)));
    const zones = pruningZones(w).map(featureCoordinatePairs);
    const segments = pruningSegments(w).map(segment=>segment.geometry.coordinates.map(([lng,lat])=>({lng,lat})));
    const all = [...route, ...parcelPts, ...zones.flat(), ...segments.flat()];
    if(all.length < 2) return "";
    const minLat = Math.min(...all.map(p=>Number(p.lat)));
    const maxLat = Math.max(...all.map(p=>Number(p.lat)));
    const minLng = Math.min(...all.map(p=>Number(p.lng)));
    const maxLng = Math.max(...all.map(p=>Number(p.lng)));
    const wBox = 640, hBox = 300, pad = 24;
    const dx = maxLng - minLng || 0.000001;
    const dy = maxLat - minLat || 0.000001;
    const cos=Math.max(.2,Math.cos((minLat+maxLat)/2*Math.PI/180));
    const scale=Math.min((wBox-pad*2)/(dx*cos),(hBox-pad*2)/dy);
    const project = (p) => {
      const x = (wBox-dx*cos*scale)/2 + (Number(p.lng)-minLng)*cos*scale;
      const y = (hBox-dy*scale)/2 + (maxLat-Number(p.lat))*scale;
      return [x,y];
    };
    const projectLine = points => points.map(p=>project(p).map(n=>n.toFixed(1)).join(",")).join(" ");
    const routeLines = routeParts.filter(a=>a.length>1).map(projectLine);
    const parcelLine = parcelPts.length > 2 ? parcelPts.map(p=>project(p).map(n=>n.toFixed(1)).join(",")).join(" ") : "";
    const start = route[0] ? project(route[0]) : null;
    const end = route[route.length-1] ? project(route[route.length-1]) : null;
    return `
      <div class="print-map-box">
        <div class="print-map-title">${pruning ? "Mapa esquemático de poda" : "Ruta / mapa esquemático del trabajo"}</div>
        <svg viewBox="0 0 ${wBox} ${hBox}" role="img" aria-label="${pruning ? "Marcado de poda" : "Ruta GPS del trabajo"}">
          <rect x="0" y="0" width="${wBox}" height="${hBox}" rx="18" fill="#f7f3e9"/>
          ${parcelLine ? `<polyline points="${parcelLine}" fill="none" stroke="#d2bb7a" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>` : ""}
          ${zones.map(points=>`<polygon points="${projectLine(points)}" fill="#edcb89" stroke="#8b5419" stroke-width="3"/>`).join("")}
          ${segments.map(points=>`<polyline points="${projectLine(points)}" fill="none" stroke="#a65a17" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`).join("")}
          ${routeLines.map(line=>`<polyline points="${line}" fill="none" stroke="#1f7ed0" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"/>`).join("")}
          ${start ? `<circle cx="${start[0].toFixed(1)}" cy="${start[1].toFixed(1)}" r="7" fill="#2f7d44" stroke="#fff" stroke-width="3"/>` : ""}
          ${end ? `<circle cx="${end[0].toFixed(1)}" cy="${end[1].toFixed(1)}" r="7" fill="#a8483a" stroke="#fff" stroke-width="3"/>` : ""}
        </svg>
        <div class="print-map-legend">${pruning ? `${segments.length ? "<span>Líneas ocres · tramos podados</span>" : ""}${zones.length ? "<span>Relleno ocre · superficies anteriores</span>" : ""}` : "<span>Verde: comienzo</span><span>Rojo: fin</span><span>Azul: recorrido GPS</span>"}<span>Oro: parcela</span></div>
      </div>`;
  }

  function reportRowsHtml(items){
    return items.map(([k,v]) => `<div class="row"><span>${escapeHtml(k)}</span><strong>${escapeHtml(v)}</strong></div>`).join("");
  }

  function printableReportHtml(w){
    const work = normalizeWorkForReport(w, state.reportOrigin || "work") || w || {};
    const beginEvent = eventByName(work, "comienzo");
    const endEvent = eventByName(work, "fin");
    const startMs = toMs(work.startedAt) || eventMs(beginEvent) || toMs(work.finalSnapshot?.startedAt);
    const endMs = toMs(work.finishedAt) || eventMs(endEvent) || toMs(work.finalSnapshot?.finishedAt);
    const ws = windStats(work.windReadings || []);
    const stopCount = (work.stopLog || []).filter(st=>!st.excludedFromStoppedTime&&!/interrupci[oó]n|reapertura/i.test(st.reason||"")).length || work.stops || 0;
    const gpsWarnings = gpsWarningsTextList(work);
    const routeSvg = routeSvgForPrint(work);
    const events = (work.events || []).map(ev => `<tr><td>${escapeHtml(ev.timeLabel || timeLabelHMS(eventMs(ev)))}</td><td>${escapeHtml(ev.type || "—")}</td><td>${escapeHtml(ev.label || "—")}</td><td>${escapeHtml(formatMeters(ev.accuracy))}</td><td>${escapeHtml(ev.notes || "")}</td></tr>`).join("");
    const incidents = (work.incidents || []).map(inc => `<tr><td>${escapeHtml(inc.timeLabel || "—")}</td><td>${escapeHtml(inc.type || "—")}</td><td>${escapeHtml(inc.status || "—")}</td><td>${escapeHtml(formatMeters(inc.accuracy))}</td><td>${escapeHtml(inc.notes || "")}</td></tr>`).join("");
    const windRows = (work.windReadings || []).map(r => {
      if(r.status === "error") return `<tr><td>${escapeHtml(r.timeLabel || "—")}</td><td>Sin dato</td><td>—</td><td>—</td><td>${escapeHtml(r.source || WIND_SOURCE_NAME)}</td><td>${escapeHtml(r.error || "Error de consulta automática")}</td></tr>`;
      return `<tr><td>${escapeHtml(r.timeLabel || "—")}</td><td>${escapeHtml(formatWind(r.kmh))}</td><td>${escapeHtml(windDirectionText(r.directionDeg))}</td><td>${escapeHtml(isFinite(Number(r.gustKmh)) ? formatWind(r.gustKmh) : "—")}</td><td>${escapeHtml(r.source || WIND_SOURCE_NAME)}</td><td>${escapeHtml(r.coordinateSource || "—")}</td></tr>`;
    }).join("");
    const windSection = shouldTrackWindForWork(work)
      ? `<h2>Viento</h2><div class="grid">${reportRowsHtml([["Último", ws.latestReading ? formatWindReading(ws.latestReading) : "—"],["Media", ws.avg === null ? "—" : formatWind(ws.avg)],["Máximo", ws.max === null ? "—" : formatWind(ws.max)],["Registros válidos", String(ws.count)],["Fuente", WIND_SOURCE_NAME],["Modo", "Automático cada 30 min"]])}</div>${windRows ? `<table><thead><tr><th>Hora</th><th>Velocidad</th><th>Dirección</th><th>Racha</th><th>Fuente</th><th>Ubicación/error</th></tr></thead><tbody>${windRows}</tbody></table>` : `<div class="warn">Sin datos automáticos disponibles.</div>`}`
      : `<h2>Viento</h2><div class="warn">No aplicable: el viento solo se registra en tratamientos fitosanitarios.</div>`;
    const observations = (work.day && work.day.notes) ? String(work.day.notes).trim() : "Sin observaciones registradas.";
    const routeWarning = (work.distanceM || 0) > 20 && recoverRouteForReport(work).length < 2 ? "Ruta no disponible: distancia registrada sin puntos GPS suficientes." : "";
    const avgSpeed = reportAverageSpeed(work);
    return `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Informe Pazo Baión GPS</title>
      <style>
        @page{size:A4;margin:12mm}*{box-sizing:border-box}body{margin:0;background:#f8f3e8;color:#173f2b;font-family:Georgia,'Times New Roman',serif;font-size:12.5px;line-height:1.35}.page{max-width:820px;margin:0 auto;background:#fffdf7;border:1px solid #d9c998;border-radius:18px;padding:22px}.top{border-bottom:2px solid #d9c998;padding-bottom:12px;margin-bottom:16px}h1{margin:0;color:#103f2a;font-size:28px;letter-spacing:.02em}h2{margin:18px 0 8px;color:#103f2a;font-size:18px;border-bottom:1px solid #e3d7b8;padding-bottom:5px}.sub{font-family:Arial,sans-serif;color:#6d6a5d;font-size:13px;margin-top:4px}.chip{display:inline-block;margin-top:10px;border:1px solid #a8cdb1;background:#edf7ed;color:#2f7d44;border-radius:999px;padding:5px 12px;font-weight:700}.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px}.row{border:1px solid #e1d4ad;border-radius:10px;padding:8px 10px;background:#fffef9;display:flex;justify-content:space-between;gap:12px}.row span{font-family:Arial,sans-serif;color:#6d6a5d}.row strong{text-align:right;color:#103f2a}.warn{border:1px solid #e1c27a;background:#fff6dd;color:#7a520b;border-radius:12px;padding:10px 12px;margin:10px 0;font-family:Arial,sans-serif}.print-map-box{border:1px solid #d9c998;border-radius:14px;padding:10px;background:#fffaf0}.print-map-title{font-weight:bold;margin-bottom:7px}.print-map-legend{display:flex;gap:14px;flex-wrap:wrap;font-family:Arial,sans-serif;font-size:10px;color:#6d6a5d;margin-top:6px}table{width:100%;border-collapse:collapse;font-family:Arial,sans-serif;font-size:11px;background:#fffef9}th,td{border:1px solid #e1d4ad;padding:6px;text-align:left;vertical-align:top}th{background:#f5efd9;color:#103f2a}.footer{margin-top:20px;border-top:1px solid #e3d7b8;padding-top:10px;font-family:Arial,sans-serif;color:#6d6a5d;font-size:11px}@media print{body{background:white}.page{border:0;padding:0}.no-print{display:none!important}}
      </style></head><body><main class="page">
        <section class="top"><h1>${workIsCompleted(work) ? "PAZO BAION GPS - INFORME DE TRABAJO" : "PAZO BAION GPS - TRABAJO PENDIENTE"}</h1><div class="sub">Generado localmente desde este dispositivo · ${escapeHtml(new Date().toLocaleString('es-ES'))}</div><div class="chip">${workIsCompleted(work) ? "Informe definitivo" : "Trabajo pendiente · sin finalizar"}</div></section>
        ${gpsWarnings.length ? `<div class="warn"><strong>Advertencias GPS:</strong> ${escapeHtml(gpsWarnings.join("; "))}</div>` : ""}
        ${routeWarning ? `<div class="warn"><strong>${escapeHtml(routeWarning)}</strong></div>` : ""}
        <h2>Cabecera</h2><div class="grid">${reportRowsHtml([["Parcela", work.parcel || "—"],["Trabajo", work.type || "—"],["Fecha", dateLabelDMY(reportDateSource(work))],["Estado", workIsCompleted(work) ? "Finalizado" : "Pendiente de terminar"],["Inicio", timeLabelHMS(startMs)],["Fin", timeLabelHMS(endMs)]])}</div>
        <h2>Tiempos y recorrido</h2><div class="grid">${reportRowsHtml([["Tiempo activo", fmtTime(reportEffectiveActiveMs(work))],["Tiempo parado", fmtTime(reportStoppedMs(work))],["Tiempo total transcurrido", fmtTime(reportWallMs(work))],["Distancia", ((work.distanceM || 0)/1000).toFixed(2).replace(".", ",") + " km"],["Recargas", String(work.refills || 0)],["Paradas", String(stopCount)],["Incidencias", String((work.incidents || []).length)],["Velocidad GPS media", avgSpeed === null ? "—" : avgSpeed.toFixed(1).replace(".", ",") + " km/h"]])}</div>
        ${isPruningWork(work)
          ? `<h2>Marcado de poda</h2><div class="grid">${reportRowsHtml([["Registro", pruningSummary(work)],["Operarios",workOperators(work).join(", ") || "—"]])}</div>`
          : `<h2>GPS y ruta</h2><div class="grid">${reportRowsHtml([["Ruta GPS disponible", routeAvailable(work) ? "Sí" : "No"],["Precisión media GPS", averageGpsAccuracyText(work)],["Puntos originales", String((work.pointsOriginal || []).length)],["Ruta depurada", String((work.pointsClean || []).length)]])}</div>`}
        ${routeSvg || ""}
        ${windSection}
        <h2>Eventos</h2>${events ? `<table><thead><tr><th>Hora</th><th>Tipo</th><th>Punto</th><th>GPS</th><th>Observación</th></tr></thead><tbody>${events}</tbody></table>` : `<div class="warn">Sin eventos registrados.</div>`}
        <h2>Incidencias</h2>${incidents ? `<table><thead><tr><th>Hora</th><th>Tipo</th><th>Estado</th><th>GPS</th><th>Observación</th></tr></thead><tbody>${incidents}</tbody></table>` : `<div class="warn">Sin incidencias registradas.</div>`}
        <h2>Observaciones</h2><div class="row"><span>Observaciones</span><strong>${escapeHtml(observations)}</strong></div>
        <div class="footer">Pazo Baión GPS · ${escapeHtml(VERSION)}</div>
      </main></body></html>`;
  }

  async function shareFinalReport(w){
    try{
      const work = normalizeWorkForReport(w, state.reportOrigin || "work") || w || {};
      const html = printableReportHtml(work);
      const filename = safeFilename(work, "informe_pazo_baion", "html");
      const title = workIsCompleted(work) ? "Informe Pazo Baion GPS" : "Trabajo pendiente Pazo Baion GPS";
      const text = buildShareSummaryText(work);
      if(window.File && navigator.canShare){
        const file = new File([html], filename, {type:"text/html"});
        if(navigator.canShare({files:[file]})){
          try{
            await navigator.share({title, text:"Informe estructurado generado localmente desde Pazo Baión GPS.", files:[file]});
            return;
          }catch(err){
            if(err && err.name === "AbortError") return;
          }
        }
      }
      if(navigator.share){
        try{ await navigator.share({title, text}); return; }
        catch(err){ if(err && err.name === "AbortError") return; }
      }
      downloadBlob(filename, html, "text/html");
      toast("Informe generado como archivo HTML para guardar o enviar.");
    }catch(err){
      console.error("No se pudo compartir el informe final", err);
      toast("No se pudo generar el informe para compartir o guardar.");
    }
  }

  async function exportDocumentPdf(w){
    const btn=$("printFinalReportBtn");
    if(btn?.disabled)return;
    if(!window.PAZO_BAION_PDF){
      toast("El generador de PDF no está disponible. Revisa que pdf-v95.js esté junto a la aplicación.");
      return;
    }
    const previousLabel=btn?.textContent;if(btn){btn.disabled=true;btn.textContent="Preparando PDF…";}
    try{
      const work = normalizeWorkForReport(w, "pdf");
      const pruning = isPruningWork(work);
      const mapWork={...work,parcelFeatures:workGeometries(work),routeSections:routeSections(work),pruningZones:pruningZones(work),pruningSegments:pruningSegments(work)};
      const mapImage=await window.PBGPSReportMap.create(mapWork);
      const blob = window.PAZO_BAION_PDF.createDocument({
        mapImage,work:mapWork,
        operators:workOperators(work),
        completed:workIsCompleted(work),
        activeMs:reportEffectiveActiveMs(work),
        stoppedMs:reportStoppedMs(work),
        elapsedMs:reportWallMs(work),
        computedMs:reportTotalMs(work),
        daily:pruning ? pruningReportDays(work).map(day=>({...day,label:formatDayDate(new Date(`${day.date}T12:00:00`))})) : dailyWorkBreakdown(work),
        jornadas:pruning ? [] : workJornadas(work),
        gpsAverage:averageGpsAccuracyText(work),
        windStats:windStats(work.windReadings||[]),
        isPhytosanitary:shouldTrackWindForWork(work),
        geographicWarnings:reportGeoWarning(work)
      });
      const name=safeFilename(work,"informe_documental","pdf");
      const url=URL.createObjectURL(blob);
      const a=document.createElement("a");
      a.href=url;a.download=name;a.style.display="none";
      document.body.appendChild(a);a.click();
      setTimeout(()=>{URL.revokeObjectURL(url);a.remove();},5000);
    }catch(err){
      console.error("Fallo creando PDF",err);
      toast("No se pudo generar el PDF: "+(err.message || "error no especificado"));
    }finally{if(btn){btn.disabled=false;btn.textContent=previousLabel;}}
  }

  function printReportPdf(w){
    try{
      const html = printableReportHtml(w);
      const win = window.open("", "_blank");
      if(!win){
        downloadBlob(safeFilename(w, "informe_imprimible", "html"), html, "text/html");
        toast("No se pudo abrir la vista de impresión. Se descargó un informe HTML imprimible.");
        return;
      }
      win.document.open();
      win.document.write(html);
      win.document.close();
      setTimeout(() => {
        try{ win.focus(); win.print(); }
        catch(err){ console.warn("No se pudo lanzar impresión", err); }
      }, 500);
    }catch(err){
      console.error("No se pudo generar informe imprimible", err);
      toast("No se pudo generar el informe imprimible del trabajo.");
    }
  }

  async function shareReportSummary(w){
    const text = buildShareSummaryText(w);
    if(navigator.share){
      try{ await navigator.share({ title:"Resumen Pazo Baion GPS", text }); return; } catch(err){}
    }
    try{ await navigator.clipboard.writeText(text); toast("Resumen copiado al portapapeles."); }
    catch{ toast(text); }
  }


  function workIsCompleted(w){
    if(w?.isTreatmentGroup)return (w.partWorks||[]).every(part=>workIsCompleted(part));
    return Boolean(
      w?.finishedAt ||
      w?.status === "finalizado" ||
      w?.status === "completado" ||
      w?.finalSnapshot?.finishedAt ||
      (Array.isArray(w?.events) && w.events.some(ev => String(ev.type || "").toLowerCase().includes("fin")))
    );
  }

  function workHistoryStatus(w){
    return workIsCompleted(w) ? "Completado" : "Pendiente";
  }

  function workHistoryDate(w){
    const raw = w?.finishedAt || w?.startedAt || w?.createdAt || w?.id?.replace("trabajo-", "") || null;
    const n = Number(raw);
    const d = raw ? new Date(isFinite(n) && String(raw).length >= 10 ? n : raw) : null;
    return d && !isNaN(d.getTime()) ? d.toLocaleDateString("es-ES") : "Sin fecha";
  }

  function upsertPendingWorkInHistory(){
    if(!state.work || workIsCompleted(state.work) || state.finishingWorks.has(state.work.id)) return;
    ensureTimeline(state.work);
    const snap = serializeWork({...state.work, status:"pendiente"});
    return saveHistorySnapshotProtected(snap, "trabajo pendiente");
  }

  async function recoverActiveWorkToHistory(){
    const active = new Map(getActiveRecords().map(work=>[work.id,work]));
    const history = new Map(getHistoryEntries().map(work=>[work.id,work]));
    const ids = new Set([...active.keys(),...[...history.values()].filter(work=>work.pendingFinishAt).map(work=>work.id)]);
    for(const id of ids){
      const saved = active.get(id);
      const archived = history.get(id);
      const newest = mergeWorkSnapshots([archived],[saved]).get(id);
      if(newest === archived && !archived.pendingFinishAt){
        if(saved && !archived.compactedForStorage) removeActiveRecord(saved);
        continue;
      }
      const work = clonePlain(newest);
      const at = Math.max(toMs(work.startedAt) || 0,lastKnownWorkAt(work) || toMs(work.createdAt) || Date.now());
      if(work.pendingFinishAt) completeRecordedFinish(work);
      if(!workIsCompleted(work)){
        if(isPruningWork(work) && work.status === "trabajando"){
          closePruningVisit(work,at,false,pruningContext(work,at));
        }else{
          closeInterruptedWork(work,at,"Reapertura tras interrupción del navegador");
          work.status = "pendiente";
        }
      }
      work.savedAt = newest.savedAt || new Date(at).toISOString();
      if(await archiveWorkSnapshot(work)){
        if(saved) removeActiveRecord(saved);
      }else toast("La ficha recuperable sigue guardada. No se ha podido incorporar al historial.");
    }
  }

  function historicWorkTimestamp(w){
    return toMs(w?.startedAt)||toMs(w?.createdAt)||toMs(w?.finishedAt)||toMs(w?.savedAt)||0;
  }
  function matchesHistoryType(type, selection){
    if(selection==='all')return true;
    const t=normalizePlainText(type||'');
    if(selection==='fitosanitarios')return isPhytosanitaryWorkType(type);
    if(selection==='desbroce')return t.includes('desbroc');
    if(selection==='poda')return t==='poda';
    if(selection==='otros')return !isPhytosanitaryWorkType(type)&&!t.includes('desbroc')&&t!=='poda';
    return selection.startsWith('custom:') && t===selection.slice(7);
  }
  function updateHistoryTypeOptions(hist){
    const sel=$('historyWorkType');
    const catalog=[['all','Todos los tipos'],['fitosanitarios','Aplicación de fitosanitarios'],['desbroce','Desbroce'],['poda','Poda'],['otros','Otros trabajos']];
    const known=new Set(['','otro','otros','desbroce','poda','aplicacion de fitosanitarios']);
    for(const w of hist){
      const type=String(w.type||'').trim(), n=normalizePlainText(type);
      if(!n||isPhytosanitaryWorkType(type)||n.includes('desbroc')||known.has(n))continue;
      if(!catalog.some(([value])=>value==='custom:'+n))catalog.push(['custom:'+n,type]);
    }
    sel.replaceChildren();
    for(const [value,label] of catalog){const o=document.createElement('option');o.value=value;o.textContent=label;sel.appendChild(o);}
    sel.value=state.historyWorkType||'all';
    if(!sel.value){sel.value='all';state.historyWorkType='all';}
  }
  function renderHistory(){
    upsertPendingWorkInHistory();
    const scope = state.historyScope;
    const matchingParcel = w=>scope?.parcels.findIndex(feature=>workMatchesParcel(w,feature,scope.layerSetId));
    const hist = scope ? getHistoryEntries().filter(w=>matchingParcel(w)>=0) : getHistoryEntries();
    $("historyScopeTitle").textContent = scope
      ? (scope.parcels.length === 1 ? featureName(scope.parcels[0]) : `${scope.parcels.length} parcelas seleccionadas`)
      : "Todos los trabajos de la explotación";
    const campaignSelect=$('historyCampaign');
    const choice=state.historyCampaign||'all';
    const years=[...new Set(hist.map(campaignOfWork).filter(y=>y&&y>=2000))].sort((a,b)=>b-a);
    campaignSelect.replaceChildren();
    const all=document.createElement('option');all.value='all';all.textContent='Todas las campañas';campaignSelect.appendChild(all);
    years.forEach(y=>{const o=document.createElement('option');o.value=String(y);o.textContent=`Campaña ${y}`;campaignSelect.append(o);});
    campaignSelect.value=choice;
    if(!campaignSelect.value){campaignSelect.value='all';state.historyCampaign='all';}
    updateHistoryTypeOptions(hist);
    const filter=state.historyFilter||'all';
    qsa('[data-history-filter]').forEach(btn=>btn.classList.toggle('active',btn.dataset.historyFilter===filter));
    const inYear=hist.filter(w=>state.historyCampaign==='all'||Number(campaignOfWork(w))===Number(state.historyCampaign));
    const groups=new Map(),singles=[];
    for(const w of inYear){
      const key=!scope&&isPhytosanitaryWorkType(w.type)?treatmentKey(w):null;
      if(!key){singles.push(w);continue;}
      if(!groups.has(key))groups.set(key,{id:w.treatmentId,campaign:Number(w.campaign),number:Number(w.treatmentNumber),works:[]});
      groups.get(key).works.push(w);
    }
    const rows=[];
    for(const group of groups.values()){
      if(!matchesHistoryType('Aplicación de fitosanitarios',state.historyWorkType))continue;
      const pending=group.works.some(w=>!workIsCompleted(w));
      if(filter==='pending'&&!pending||filter==='completed'&&pending)continue;
      const parcels=[...new Set(group.works.map(w=>w.parcel||'Sin nombre'))];
      const starts=group.works.map(historicWorkTimestamp).filter(Boolean).sort((a,b)=>a-b);
      const date=starts.length?new Date(starts[0]).toLocaleDateString('es-ES'):'Fecha no disponible';
      rows.push({time:starts[0]||0,kind:'group',key:`${group.campaign}-${group.id}`,html:`<button type="button" class="v98-history-item v98-treatment-item" data-treatment-group="${escapeHtml(group.id)}" data-campaign="${group.campaign}" aria-label="Abrir tratamiento ${group.number}, campaña ${group.campaign}">
        <span class="v98-history-item-main"><strong>Tratamiento ${group.number} · ${group.campaign}</strong><small>${escapeHtml(date)} · Aplicación de fitosanitarios</small><span class="v98-parcel-names">${escapeHtml(parcels.join(' · '))}</span><small>${group.works.length} ficha(s) · ${parcels.length} parcela(s)</small></span>
        <span class="v98-history-item-side"><span class="history-status ${pending?'pending':'completed'}">${pending?'Pendiente':'Completado'}</span><span class="v98-chevron" aria-hidden="true">›</span></span>
      </button>`});
    }
    for(const w of singles){
      if(!matchesHistoryType(w.type,state.historyWorkType))continue;
      const completed=workIsCompleted(w);
      if(filter==='pending'&&completed||filter==='completed'&&!completed)continue;
      const cls=completed?'completed':'pending';
      rows.push({time:historicWorkTimestamp(w),kind:'single',key:w.id,parcelIndex:matchingParcel(w),html:`<button type="button" class="v98-history-item" data-history-id="${escapeHtml(String(w.id))}" aria-label="Abrir ficha ${escapeHtml(w.parcel||'Sin nombre')}">
        <span class="v98-history-item-main"><strong>${escapeHtml(w.parcel||'Parcela sin nombre')}</strong><small>${escapeHtml(workHistoryDate(w))} · ${escapeHtml(w.type||'Trabajo sin tipo')}</small>${isPhytosanitaryWorkType(w.type)?`<span class="v98-parcel-names">${escapeHtml(treatmentCaption(w) || 'Tratamiento sin número asignado')}</span>`:''}</span>
        <span class="v98-history-item-side"><span class="history-status ${cls}">${workHistoryStatus(w)}</span><span class="v98-chevron" aria-hidden="true">›</span></span>
      </button>`});
    }
    rows.sort((a,b)=>b.time-a.time || a.kind.localeCompare(b.kind) || String(a.key).localeCompare(String(b.key)));
    let list = rows.map(row=>row.html).join('');
    if(scope?.parcels.length > 1){
      list = scope.parcels.map((feature,index)=>{
        const items = rows.filter(row=>row.parcelIndex===index);
        return items.length ? `<h3 class="v982-history-heading">${escapeHtml(featureName(feature))}</h3>${items.map(row=>row.html).join('')}` : '';
      }).join('');
    }
    $('historyList').innerHTML=list || '<div class="history-empty v981-history-empty">No hay trabajos que coincidan con la selección y los filtros.</div>';
    qsa('[data-treatment-group]').forEach(button=>button.onclick=()=>{
      const id=button.dataset.treatmentGroup,campaign=Number(button.dataset.campaign);
      const group=activeTreatmentGroups(campaign).find(g=>g.id===id);
      if(group)openReportForWork(buildTreatmentReport(group),'history');
      else toast('No se encuentran las fichas del tratamiento.');
    });
    qsa('[data-history-id]').forEach(button=>button.onclick=()=>{
      const w=getHistoryEntries().find(w=>w.id===button.dataset.historyId);
      if(w)openReportForWork(w,'history');
    });
  }

  function closeInfoModal(id){$(id).classList.add('hidden');}
  function selectedAssignmentMode(){return document.querySelector('input[name="assignmentMode"]:checked')?.value||'new';}
  function refreshAssignmentChoices(){
    const year=Number($('assignmentCampaign').value);
    const sel=$('assignmentExisting');
    const old=sel.value;
    sel.replaceChildren();
    const groups=Number.isInteger(year)?activeTreatmentGroups(year):[];
    for(const g of groups){
      const opt=document.createElement('option');opt.value=g.id;
      opt.textContent=`Tratamiento ${g.number} · ${year} (${new Set(g.works.map(w=>w.parcel)).size} parcelas)`;
      sel.appendChild(opt);
    }
    if(groups.some(g=>g.id===old))sel.value=old;
    const mode=selectedAssignmentMode();
    $('assignmentExistingWrap').classList.toggle('hidden',mode!=='existing');
    $('assignmentManualWrap').classList.toggle('hidden',mode!=='manual');
    $('assignmentFeedback').textContent=mode==='existing'
      ?(groups.length?'La ficha se vinculará al tratamiento seleccionado.':'No hay tratamientos de esta campaña: puedes crear uno nuevo.')
      :mode==='new'?'Se reservará el siguiente número libre, sin reutilizar números eliminados.'
      :mode==='manual'?'Solo para regularizar trabajos históricos. Un número ya usado debe seleccionarse como tratamiento existente.'
      :'Se quitará la vinculación, pero la ficha y su recorrido permanecerán intactos.';
    $('saveTreatmentAssignment').disabled=mode==='existing'&&!groups.length;
  }
  function renderTreatmentIdentity(w){
    const box=$('reportTreatmentIdentity');
    if(!box)return;
    const relevant=!!w && (w.isTreatmentGroup || isPhytosanitaryWorkType(w.type));
    box.classList.toggle('hidden',!relevant);
    if(!relevant)return;
    $('reportTreatmentCampaign').textContent=String(campaignOfWork(w)||'Sin fecha');
    $('reportTreatmentNumber').textContent=Number(w.treatmentNumber)>0?`Tratamiento ${w.treatmentNumber}`:'Sin asignar';
    const edit=$('editTreatmentAssignment');
    edit.classList.toggle('hidden',state.reportOrigin!=='history');
    edit.textContent=Number(w.treatmentNumber)>0?'Editar asignación':'Asignar / editar tratamiento';
  }
  function openTreatmentAssignment(){
    const w=state.reportWork;
    if(state.reportOrigin!=='history'||!w||!(w.isTreatmentGroup||isPhytosanitaryWorkType(w.type)))return;
    const partCount=w.isTreatmentGroup?(w.partWorks||[]).length:1;
    $('assignmentScopeText').textContent=w.isTreatmentGroup
      ?`Esta operación afectará a las ${partCount} fichas del tratamiento, sin modificar recorridos ni fechas.`
      :`Ficha de ${w.parcel||'parcela sin nombre'}. Puedes asignar un número nuevo o vincularla a otro tratamiento de la campaña.`;
    $('assignmentCampaign').value=String(campaignOfWork(w)||new Date().getFullYear());
    $('assignmentManualNumber').value='';
    const unlink=$('assignmentUnlinkOption');
    unlink.classList.toggle('hidden',!(w.treatmentNumber>0));
    const prefer=w.treatmentNumber?'existing':'new';
    const radio=document.querySelector(`input[name="assignmentMode"][value="${prefer}"]`);
    radio.checked=true;
    refreshAssignmentChoices();
    if(w.treatmentId && Number(w.campaign)===Number($('assignmentCampaign').value)){
      const select=$('assignmentExisting');
      if([...select.options].some(o=>o.value===w.treatmentId))select.value=w.treatmentId;
    }
    $('treatmentAssignmentModal').classList.remove('hidden');
  }
  async function saveTreatmentAssignment(){
    if(state._savingAssignment)return;
    const current=state.reportWork;
    if(state.reportOrigin!=='history'||!current)return;
    const campaign=Number($('assignmentCampaign').value),mode=selectedAssignmentMode();
    if(!Number.isInteger(campaign)||campaign<2000||campaign>2100)return toast('Selecciona un año de campaña válido.');
    const originalIds=current.isTreatmentGroup?(current.partWorks||[]).map(w=>w.id):[current.id];
    const ids=[...new Set(originalIds.filter(x=>typeof x==='string'&&x))];
    if(!ids.length||ids.length!==originalIds.length)return toast('No se identifican todas las fichas. No se modificó ninguna.');
    if(ids.some(id=>state.finishingWorks.has(id))) return toast('Espera a que termine el cierre de la ficha.');
    const entries=getHistoryEntries();
    const matching=ids.map(id=>entries.find(w=>w.id===id));
    if(matching.some(w=>!w||!isPhytosanitaryWorkType(w.type)))return toast('Las fichas del tratamiento no están disponibles o no son fitosanitarias.');
    if(state.work?.status==='trabajando' && ids.includes(state.work.id))return toast('No se puede editar mientras el trabajo esté en marcha. Detén primero su seguimiento.');
    const archive=window.PAZO_BAION_ARCHIVE;
    if(!archive?.putWorks||!archive?.nextNumber)return toast('El archivo IndexedDB no está disponible: no se cambia ningún dato.');
    let next=null,existingGroup=null;
    if(mode==='existing'){
      existingGroup=activeTreatmentGroups(campaign).find(g=>g.id===$('assignmentExisting').value);
      if(!existingGroup)return toast('Selecciona un tratamiento existente válido.');
      next={campaign,treatmentId:existingGroup.id,treatmentNumber:existingGroup.number};
    }else if(mode==='manual'){
      const number=Number($('assignmentManualNumber').value);
      if(!Number.isSafeInteger(number)||number<1||number>9999)return toast('Escribe un número histórico entero entre 1 y 9999.');
      const occupied=activeTreatmentGroups(campaign).find(g=>g.number===number);
      if(occupied)return toast(`El Tratamiento ${number} ya existe en esta campaña. Usa «Vincular a un tratamiento existente».`);
      next={campaign,treatmentNumber:number,treatmentId:`tratamiento-${campaign}-${number}`};
    }else if(mode==='new'){
      next={campaign};
    }else if(mode==='unlink'){
      if(!current.treatmentId)return toast('Esta ficha no tiene número asignado.');
      next=null;
    }else return toast('Selecciona una opción válida.');
    if(next?.treatmentId && matching.every(w=>Number(w.campaign)===campaign && w.treatmentId===next.treatmentId)){
      closeInfoModal('treatmentAssignmentModal');return toast('Esta ficha ya pertenece al tratamiento indicado.');
    }
    const message=current.isTreatmentGroup
      ?`¿Cambiar la asignación de las ${ids.length} fichas de este tratamiento?\n\nSe conservarán sus recorridos GPS, fechas y datos originales.`
      :`¿Cambiar la asignación de esta ficha?\n\nSe conservarán todos sus recorridos y datos originales.`;
    if(!confirm(message))return;
    const btn=$('saveTreatmentAssignment');state._savingAssignment=true;btn.disabled=true;
    try{
      await state.archiveWriteQueue.catch(()=>{});
      if(mode==='new'){
        const highest=Math.max(0,...activeTreatmentGroups(campaign).map(g=>g.number));
        const number=await archive.nextNumber(campaign,highest);
        if(!Number.isSafeInteger(number)||number<1)throw new Error('No se pudo reservar el número');
        next={campaign,treatmentNumber:number,treatmentId:`tratamiento-${campaign}-${number}`};
      }
      // Comprobación final de conflictos, antes de modificar las fichas.
      if(next?.treatmentId){
        const duplicate=activeTreatmentGroups(campaign).find(g=>g.number===next.treatmentNumber && g.id!==next.treatmentId);
        if(duplicate)throw new Error('El número está utilizado por otro tratamiento; vuelve a seleccionar el destino.');
      }
      const now=new Date().toISOString();
      const revised=matching.map(w=>{
        const out=clonePlain(w);
        if(!next){delete out.treatmentId;delete out.treatmentNumber;out.campaign=campaign;}
        else Object.assign(out,next);
        out.savedAt=now;
        return out;
      });
      // La operación de varias parcelas debe confirmarse completa o no guardarse ninguna en IndexedDB.
      await archive.putWorks(revised);
      if(next?.treatmentNumber){
        try{await archive.ensureMinimumNumber(campaign,next.treatmentNumber);}
        catch(err){console.warn('No se pudo actualizar el contador reservado',err);}
      }
      const replacements=new Map(revised.map(w=>[w.id,w]));
      state.historyCache=getHistoryEntries().map(w=>replacements.get(w.id)||w);
      if(revised.filter(w=>!writeLocalWork(w)).length)toast('Cambios archivados en IndexedDB; el espejo local no admite más datos. Exporta una copia JSON.');
      for(const active of getActiveRecords().filter(w=>replacements.has(w.id))){
        const updated={...active,...next};
        if(!next){delete updated.treatmentId;delete updated.treatmentNumber;updated.campaign=campaign;}
        updated.savedAt=now;
        if(!saveActiveSnapshot(updated))toast('El trabajo activo no pudo actualizarse en la copia local. Exporta una copia de seguridad.');
      }
      if(state.work && replacements.has(state.work.id)){
        Object.assign(state.work,replacements.get(state.work.id));
      }
      closeInfoModal('treatmentAssignmentModal');
      state.reportParentGroup=null;
      const target=current.isTreatmentGroup && next?.treatmentId
        ?activeTreatmentGroups(campaign).find(g=>g.id===next.treatmentId)
        :null;
      const item=current.isTreatmentGroup?revised[0]:revised[0];
      if(target)await openReportForWork(buildTreatmentReport(target),'history');
      else if(current.isTreatmentGroup && revised.length>1){show('screen-history');}
      else await openReportForWork(item,'history');
      toast('Asignación de tratamiento guardada.');
    }catch(err){toast('No se aplicó el cambio: '+(err?.message||err));}
    finally{state._savingAssignment=false;btn.disabled=false;}
  }

  function exportSelectedRecord(){
    const w=state.reportWork;
    if(state.reportOrigin!=='history'||!w)return;
    const parts=w.isTreatmentGroup?(w.partWorks||[]):[w];
    const payload={format:'PAZO_BAION_GPS_ARCHIVO_V97',version:VERSION,exportedAt:new Date().toISOString(),
      selection:w.isTreatmentGroup?'tratamiento':'ficha',treatmentId:w.treatmentId||null,
      warning:'Copia individual para restauración sin sobrescritura. Puede contener información geográfica y fotografías.',
      works:parts.map(part=>{
        const original=getHistoryEntries().find(x=>x.id===part.id);
        return clonePlain(original||part);
      }),counters:w.treatmentNumber&&w.campaign?[{campaign:String(w.campaign),last:Number(w.treatmentNumber)}]:[]};
    const suffix=w.isTreatmentGroup?`TRATAMIENTO_${w.campaign}_${w.treatmentNumber}`:`FICHA_${safeFileNamePart(w.parcel)}_${safeFileNamePart(w.id)}`;
    downloadBlob(`PAZO_BAION_${suffix}_${todayIso()}.json`,JSON.stringify(payload,null,2),'application/json');
  }

  async function deleteSelectedRecord(){
    const w=state.reportWork;
    if(state.reportOrigin!=='history'||!w)return;
    const ids=(w.isTreatmentGroup?(w.partWorks||[]):[w]).map(part=>part.id).filter(Boolean);
    const unique=[...new Set(ids)];
    if(!unique.length)return toast('No se puede identificar esta ficha. No se ha borrado nada.');
    if(unique.some(id=>state.finishingWorks.has(id))) return toast('Espera a que termine el cierre de la ficha.');
    if([...getActiveRecords(),state.work].some(work=>work && !workIsCompleted(work) && unique.includes(work.id)))return toast('Esta ficha es un trabajo activo. Finalízalo o detén su recuperación antes de eliminarlo.');
    const group=!!w.isTreatmentGroup;
    const label=group?`Tratamiento ${w.treatmentNumber} de la campaña ${w.campaign} (${unique.length} fichas)`:`${w.parcel||'Sin nombre'} · ${workHistoryDate(w)}`;
    if(!confirm(`¿Eliminar ${group?'TODO este tratamiento':'SOLO esta ficha'}?\n\n${label}\n\nEs recomendable exportar antes su JSON desde esta ficha.`))return;
    const expected=group?'ELIMINAR TRATAMIENTO':'ELIMINAR';
    if(prompt(`Para confirmar, escribe exactamente ${expected}:`)!==expected){toast('Eliminación cancelada.');return;}
    const archive=window.PAZO_BAION_ARCHIVE;
    if(!archive?.deleteWorks)return toast('No está disponible IndexedDB. Se ha cancelado el borrado para evitar que reaparezcan fichas al reiniciar.');
    const btn=$('deleteCurrentRecord');btn.disabled=true;
    try{
      await state.archiveWriteQueue.catch(()=>{});
      await archive.deleteWorks(unique);
      state.historyCache=getHistoryEntries().filter(item=>!unique.includes(item.id));
      for(const id of unique) storage.remove(LS.historyRecord+id);
      for(const active of getActiveRecords().filter(work=>unique.includes(work.id))) removeActiveRecord(active);
      if(!storage.set(LS.history,legacyHistory().filter(item=>!unique.includes(item?.id)))){
        toast('El borrado se confirmó en IndexedDB, pero no se pudo actualizar el historial antiguo.');
      }
      state.reportWork=null;state.reportParentGroup=null;state.reportHistoryIndex=null;
      show('screen-history');
      toast(group?'Tratamiento eliminado de este dispositivo.':'Ficha eliminada de este dispositivo.');
    }catch(err){toast('No se realizó el borrado: '+(err?.message||err));}
    finally{btn.disabled=false;}
  }

  function restoreIfPossible(){
    const selection = storage.get(LS.currentLayers);
    if(selection){
      if(!selection.id && isValidParcelsGeoJSON(selection.parcelsGeoJSON)){
        setActiveLayers(selection.parcelsGeoJSON,selection.incidentsGeoJSON,null,{restore:true,dirty:!!selection.dirty});
      }
      return;
    }
    if(storage.get(LS.layerSetId)) return;
    const version = ["08","07","06"].find(v=>isValidParcelsGeoJSON(storage.get(`pbgps_parcel_geojson_v${v}`)));
    if(version){
      const map = storage.get(`pbgps_parcel_geojson_v${version}`);
      const incidents = storage.get(`pbgps_incident_layer_geojson_v${version}`);
      setActiveLayers(map,incidents,null,{restore:true});
    }
  }

  function goAfterMapReady(){
    if(!isValidParcelsGeoJSON(state.parcelsGeoJSON)){
      toast("No hay capa de parcelas válida cargada en este dispositivo.");
      return;
    }
    show("screen-parcel-select");
  }

  function bind(){
    $("changeTerminalOperator").onclick = () => openTerminalOperator();
    $("cancelTerminalOperator").onclick = closeTerminalOperator;
    $("terminalOperatorForm").onsubmit = saveTerminalOperator;
    $("terminalOperatorModal").onkeydown = event => {
      if(event.key === "Escape") closeTerminalOperator();
    };
    $("openPruningDayReport").onclick = openPruningDayReport;
    $("backFromPruningDayReport").onclick = () => show("screen-history");
    $("pruningDayDate").onchange = renderPruningDayReport;
    $("pruningDayOperator").onchange = renderPruningDayReport;
    $("downloadPruningDayReport").onclick = exportPruningDayReport;
    $("nextPruningParcelBtn").onclick = () => returnToPruningParcels(state.work);
    qsa("[data-go]").forEach(b => b.addEventListener("click", () => show(b.dataset.go)));
    qsa("[data-add-list]").forEach(b => b.addEventListener("click", () => addToList(b.dataset.addList)));
    qsa("[data-edit-list]").forEach(b => b.addEventListener("click", () => editListItem(b.dataset.editList)));
    qsa("[data-delete-list]").forEach(b => b.addEventListener("click", () => deleteListItem(b.dataset.deleteList)));
    qsa("[data-history-filter]").forEach(b => b.addEventListener("click", () => { state.historyFilter = b.dataset.historyFilter; renderHistory(); }));
    $('historyCampaign').onchange=()=>{state.historyCampaign=$('historyCampaign').value;renderHistory();};
    $('historyWorkType').onchange=()=>{state.historyWorkType=$('historyWorkType').value;renderHistory();};
    $('openHistoryHelp').onclick=()=>$('historyHelpModal').classList.remove('hidden');
    $('closeHistoryHelp').onclick=()=>closeInfoModal('historyHelpModal');
    $('openTreatmentHelp').onclick=()=>$('treatmentHelpModal').classList.remove('hidden');
    $('closeTreatmentHelp').onclick=()=>closeInfoModal('treatmentHelpModal');
    $('editTreatmentAssignment').onclick=openTreatmentAssignment;
    $('assignmentCampaign').onchange=refreshAssignmentChoices;
    qsa('input[name="assignmentMode"]').forEach(r=>r.onchange=refreshAssignmentChoices);
    $('saveTreatmentAssignment').onclick=saveTreatmentAssignment;
    $('cancelTreatmentAssignment').onclick=()=>closeInfoModal('treatmentAssignmentModal');
    $('exportIncidentsGeoJSON').onclick=exportIncidentsGeoJSON;
    $('exportArchive').onclick=exportArchiveBundle;
    $('openDataManagement').onclick=()=>show('screen-data-management');
    $('backFromDataManagement').onclick=()=>show('screen-history');
    $('managementReturnBtn').onclick=()=>show('screen-history');
    $('exportCurrentRecord').onclick=exportSelectedRecord;
    $('deleteCurrentRecord').onclick=deleteSelectedRecord;
    $('backToTreatmentGroup').onclick=()=>{
      const parent=state.reportParentGroup;
      state.reportParentGroup=null;
      if(parent)openReportForWork(parent,'history');
    };
    $('importArchive').onchange=async ev=>{await importArchiveBundle(ev.target.files?.[0]);ev.target.value='';};
    $('backFromTreatmentSetup').onclick=()=>show('screen-work-type');
    $('cancelTreatmentSetup').onclick=()=>show('screen-work-type');
    $('treatmentCampaign').onchange=populateTreatmentSetup;
    document.querySelectorAll('input[name="treatmentMode"]').forEach(r=>r.onchange=populateTreatmentSetup);
    $('confirmTreatmentSetup').onclick=confirmTreatmentSetup;

    $("parcelGeojsonInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if(!file) return;
      try{
        const text = await file.text();
        const gj = JSON.parse(text);
        if(!isFeatureCollection(gj)) throw new Error("No es un GeoJSON FeatureCollection válido.");
        if(!isValidParcelsGeoJSON(gj)) throw new Error("El archivo debe contener parcelas con geometría válida. Si es INCIDENCIAS_.geojson, usa el segundo selector.");
        saveParcelsLayer(gj);
        e.target.value = "";
      }catch(err){
        $("mapLoadStatus").className = "status-card bad";
        $("mapLoadStatus").textContent = "PARCELAS.geojson no válido: " + err.message;
        updateContinueAvailability();
      }
    });

    $("incidentGeojsonInput").addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      if(!file) return;
      try{
        const text = await file.text();
        const gj = JSON.parse(text);
        if(!isValidIncidentsGeoJSON(gj)) throw new Error("No es un GeoJSON FeatureCollection válido.");
        saveIncidentsLayer(gj);
        e.target.value = "";
      }catch(err){
        $("incidentLayerStatus").className = "status-card bad";
        $("incidentLayerStatus").textContent = "INCIDENCIAS_.geojson no válido: " + err.message;
      }
    });

    $("continueAfterMap").onclick = goAfterMapReady;
    $("openHistoryFromMap").onclick = () => {
      if(state.historyScope) state.historyFilter = state.historyCampaign = state.historyWorkType = "all";
      state.historyScope = null;
      state.historyReturnTo = "screen-map-load";
      upsertPendingWorkInHistory();
      show("screen-history");
    };
    $("backFromHistory").onclick = () => show(state.historyReturnTo || "screen-map-load");
    $("backFromParcelSelect").onclick = () => show("screen-map-load");
    $("confirmParcelSelection").onclick = () => {
      if(state.selectedParcels.length) show("screen-work-type");
    };
    $("backFromWorkType").onclick = () => show("screen-parcel-select");
    $("workParcelSelect").onchange = () => {
      setCurrentParcel(state.selectedParcels[Number($("workParcelSelect").value)]);
      renderWorkTypeSelection();
    };
    $("openParcelHistory").onclick = () => openParcelHistory();
    $("viewSelectedParcel").onclick = () => show("screen-parcel-detail");
    $("repeatWorkType").onclick = () => chooseWorkType(state.repeatWorkType);
    $("previousDayHelp").onclick = () => {
      $("previousDayModal").classList.add("hidden");
      $("previousDayHelpModal").classList.remove("hidden");
    };
    $("backFromPreviousDayHelp").onclick = () => {
      $("previousDayHelpModal").classList.add("hidden");
      $("previousDayModal").classList.remove("hidden");
    };
    $("reusePreviousDay").onclick = usePreviousDayConfig;
    $("modifyPreviousDay").onclick = modifyPreviousDayConfig;
    $("closePreviousDay").onclick = closePreviousDayDialog;
    $("openPrivacy").onclick = () => $("privacyModal").classList.remove("hidden");
    $("closePrivacy").onclick = () => $("privacyModal").classList.add("hidden");
    $("saveLayerSet").onclick = saveNamedLayerSet;
    $("loadLayerSet").onclick = loadNamedLayerSet;
    $("deleteLayerSet").onclick = deleteNamedLayerSet;
    $("layerSetName").addEventListener("input", setLayerSetInfo);
    $("savedSetsDetails").addEventListener("toggle", () => { if($("savedSetsDetails").open) refreshLayerSets(); });

    $("saveDayConfig").onclick = saveDayConfig;
    $("backFromDayConfig").onclick = () => {
      const cameFromPending = !!state.pendingResumeAfterDay;
      state.pendingResumeAfterDay = null;
      show(cameFromPending ? "screen-report" : "screen-work-type");
    };
    $("expandReportMap").onclick = () => {
      $("reportMapShell").classList.add("is-expanded");
      $("expandReportMap").classList.add("hidden");
      $("collapseReportMap").classList.remove("hidden");
      afterLayoutStable(()=>state.maps.report?.invalidateSize());
    };
    $("collapseReportMap").onclick = () => {
      $("reportMapShell").classList.remove("is-expanded");
      $("collapseReportMap").classList.add("hidden");
      $("expandReportMap").classList.remove("hidden");
      afterLayoutStable(()=>state.maps.report?.invalidateSize());
    };
    $("reportBackBtn").onclick = () => {
      if(state.reportOrigin === "history") {
        if(state.reportParentGroup){const parent=state.reportParentGroup;state.reportParentGroup=null;openReportForWork(parent,'history');}
        else show("screen-history");
      } else if(isPruningWork(state.work) && workIsCompleted(state.work)) returnToPruningParcels(state.work);
      else if(workIsCompleted(state.work) && state.selectedParcels.length) show("screen-work-type");
      else show("screen-work");
    };
    if($("resumePendingWorkBtn")) $("resumePendingWorkBtn").onclick = () => resumePendingWorkFromReport();
    if($("finishPendingWorkBtn")) $("finishPendingWorkBtn").onclick = finishPendingWorkFromReport;
    $("fitAllParcels").onclick = () => {
      const b = getBoundsFromGeoJSON(state.parcelsGeoJSON);
      if(b && state.maps.all) stabilizeMap(state.maps.all, b, [25,25]);
    };
    $("changeMapFile").onclick = () => show("screen-map-load");
    $("startWorkFlow").onclick = () => show("screen-work-type");
    $("openIncidentFromParcel").onclick = () => openIncident("parcel");
    qsa("[data-work-type]").forEach(b => b.addEventListener("click", () => chooseWorkType(b.dataset.workType)));

    $("runGpsCalibration").onclick = runGpsCalibration;
    $("startAfterCalibration").onclick = () => startWorkShell(false);
    $("forceStartWork").onclick = () => startWorkShell(true);

    $("beginWorkBtn").onclick = beginWork;
    $("stopWorkBtn").onclick = openStopModal;
    $("continueWorkBtn").onclick = continueWork;
    $("incidentWorkBtn").onclick = () => openIncident("work");
    $("viewDraftReportBtn").onclick = () => {
      if(isPruningWork(state.work) && state.work.status === "trabajando") savePruningCheckpoint(Date.now());
      state.reportWork = null;
      state.reportOrigin = "work";
      state.reportHistoryIndex = null;
      state.reportParentGroup = null;
      resetReportTabs();
      show("screen-report");
    };
    $("backFromWork").onclick = () => {
      const work = state.work;
      if(isPruningWork(work) && !workIsCompleted(work)){
        if(work.startedAt || pruningSegments(work).length || pruningZones(work).length){
          if(confirm("¿Guardar el avance de poda y volver a las parcelas?")) savePruningParcel(false);
        }else{
          removeActiveRecord(work);
          state.work = null;
          returnToPruningParcels(work);
        }
        return;
      }
      if(state.work && state.work.status !== "finalizado"){
        if(!confirm("Hay un trabajo en curso. ¿Volver sin finalizar?")) return;
        upsertPendingWorkInHistory();
      }
      show(state.selectedParcels.length ? "screen-work-type" : "screen-parcel-detail");
    };
    $("centerPruningLocation").onclick = centerPruningLocation;
    $("centerTractor").onclick = () => {
      if(isPruningWork(state.work)) return centerPruningLocation();
      state.trackingFollow = true;
      if(state.currentPos && state.maps.work) state.maps.work.setView([state.currentPos.lat, state.currentPos.lng], 19);
      else centerWorkMapOnTractor(true);
    };
    $("windReadingBtn").onclick = () => recordAutomaticWind("actualizacion_usuario", {notify:true});

    $("backFromPruningZones").onclick = closePruningEditor;
    $("undoPruningPoint").onclick = () => {
      state.pruningEditor.start = null;
      updatePruningEditor();
    };
    $("selectPruningSegment").onclick = () => {
      state.pruningEditor.selecting = true;
      updatePruningEditor();
    };
    $("cancelPruningSelection").onclick = () => {
      state.pruningEditor.selecting = false;
      state.pruningEditor.selected = null;
      updatePruningEditor();
    };
    $('undoPruning99').onclick=()=>{const w=state.work,ed=state.pruningEditor;const last=w?.pruningChanges?.at(-1);if(!ed||!last||state.savingPruning||state.pruningWritePending)return;if(!confirm('¿Deshacer la última modificación de poda?'))return;const before=clonePlain(w.pruningSegments||[]);w.pruningSegments=clonePlain(last.before);w.pruningChanges.push({at:Date.now(),before,after:clonePlain(w.pruningSegments),undo:true});persistActiveWork();ed.start=null;ed.selected=null;ed.selecting=false;ed.editingIndex=null;updatePruningEditor();};
    $("removePruningSegment").onclick = removePruningSegment;
    $("savePruningProgress").onclick = () => savePruningParcel(false);
    $("finishPruningWork").onclick = () => savePruningParcel(true);
    $("finishPausedPruning").onclick = () => openPruningEditor("screen-work");
    $("expandWorkMap").onclick = () => {
      if(isPruningWork(state.work)){
        openPruningEditor("screen-work");
        if(state.pruningEditor) setPruningMapExpanded(true);
      }else{
        $("workMapShell").classList.toggle("work-map-expanded");
        $("expandWorkMap").setAttribute("aria-label",$("workMapShell").classList.contains("work-map-expanded") ? "Reducir mapa" : "Ampliar mapa");
        afterLayoutStable(()=>state.maps.work?.invalidateSize());
      }
    };
    $("expandPruningMap").onclick = () => setPruningMapExpanded(!$("screen-pruning-zones").classList.contains("pruning-map-expanded"));
    $("editPruningSegment").onclick = () => {
      const editor = state.pruningEditor;
      if(!editor || editor.selected === null || state.savingPruning) return;
      editor.editingIndex = editor.selected;
      editor.selecting = false;
      editor.start = null;
      updatePruningEditor();
    };
    $("cancelPruningEdit").onclick = () => {
      state.pruningEditor.editingIndex = null;
      state.pruningEditor.start = null;
      updatePruningEditor();
    };

    $("cancelStopModal").onclick = closeStopModal;
    qsa("[data-stop-reason]").forEach(b => b.addEventListener("click", () => handleStop(b.dataset.stopReason)));

    $("cancelIncident").onclick = closeIncident;
    $("saveIncident").onclick = saveIncident;
    $("addIncidentType").onclick = addIncidentType;

    qsa("[data-report-tab]").forEach(b => b.addEventListener("click", () => {
      qsa(".tab").forEach(t=>t.classList.remove("active"));
      b.classList.add("active");
      const w = getReportWork();
      if(!w) return;
      if(b.dataset.reportTab === "summary") renderReportSummary(w);
      if(b.dataset.reportTab === "work") renderReportWork(w);
      if(b.dataset.reportTab === "events") renderReportEvents(w);
      if(b.dataset.reportTab === "gps") renderReportGps(w);
      if(b.dataset.reportTab === "wind") renderReportWind(w);
      if(b.dataset.reportTab === "incidents") renderReportIncidents(w);
      if(b.dataset.reportTab === "export") renderReportExport(w);
    }));

    $("clearHistory").onclick = async () => {
      if(state.finishingWorks.size) return toast('Espera a que termine el cierre de la ficha.');
      if((state.work && !workIsCompleted(state.work)) || getActiveRecords().some(work=>!workIsCompleted(work)))return toast('No borres el historial mientras exista un trabajo pendiente o activo.');
      if(!confirm('ATENCIÓN: esta operación elimina todas las fichas locales, no solo un tratamiento. ¿Has exportado la copia JSON completa?'))return;
      if(prompt('Para confirmar el borrado completo, escribe BORRAR TODO:')!=='BORRAR TODO'){toast('Borrado cancelado.');return;}
      if(!confirm('ÚLTIMA CONFIRMACIÓN. ¿Borrar de forma permanente todo el historial de trabajos?'))return;
      const archive=window.PAZO_BAION_ARCHIVE;
      if(!archive)return toast('No se puede comprobar el archivo IndexedDB; borrado cancelado.');
      try{
        await state.archiveWriteQueue.catch(()=>{});
        await archive.clearWorks();
        for(const work of getHistoryEntries()) storage.remove(LS.historyRecord+work.id);
        for(const work of getActiveRecords()) removeActiveRecord(work);
        state.historyCache=[];storage.remove(LS.history);storage.remove(LS.active);
        show('screen-history');toast('Historial de trabajos borrado. Las capas y el GeoJSON original se conservan.');
      }catch(err){toast('No se ha borrado el historial: '+err.message);}
    };
  }

  function init(){
    setAppHeight();
    window.addEventListener("resize", setAppHeight);
    window.addEventListener("orientationchange", () => setTimeout(setAppHeight, 250));
    document.addEventListener("visibilitychange", () => {
      if(document.hidden){
        stopPruningLocation();
        suspendCurrentWork("Interrupción del navegador");
      }else{
        updateWakeLock();
        state.lastHeartbeatAt = Date.now();
        if(state.work){updateLiveStats();if(state.work.interruptionPending && document.querySelector("#screen-work.active"))$("workStateLabel").textContent="Interrupción técnica · confirmar al continuar";}
        startPruningLocation();
      }
    });
    window.addEventListener("pagehide", () => {
      stopPruningLocation();
      suspendCurrentWork("Interrupción del navegador");
    });
    window.addEventListener("pageshow", startPruningLocation);
    $("emergencyBackup99").onclick=()=>state.work?exportWorkBackup(state.work,"emergencia"):exportArchiveBundle();
    if("serviceWorker" in navigator && location.protocol!=="file:")navigator.serviceWorker.register("./sw.js").then(()=>navigator.serviceWorker.ready).then(()=>{const el=$("offline99");if(el)el.textContent="Aplicación preparada sin conexión (sin imágenes satelitales); comprobar tras cerrar y reabrir.";}).catch(err=>console.warn("Sin modo offline",err));
    initLists();
    loadSavedDayConfig();
    bind();
    restoreIfPossible();
    state.archiveReady = initActiveJournal().then(initWorkArchive).then(recoverActiveWorkToHistory).catch(err=>{
      console.warn("No se pudo recuperar la ficha activa",err);
    });

    (async () => {
      await initSavedLayerSets();
      await state.archiveReady;
      show("screen-map-load");
      if(!getTerminalOperator()) openTerminalOperator();
    })();
  }

  window.addEventListener("load", init);
})();

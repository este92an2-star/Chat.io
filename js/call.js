import { ref as dbRef, set as dbSet, get as dbGet, onValue, onDisconnect, push } from "https://www.gstatic.com/firebasejs/12.1.0/firebase-database.js";
import { rtdb } from "./firebase-config.js";
import { registerServiceWorker } from "./pwa.js";
import { $ } from "./utils.js";
import { ensureAnonymousAuth } from "./auth.js";

registerServiceWorker();

    let session = null;
    try { session = JSON.parse(sessionStorage.getItem('callSession') || 'null'); } catch { session = null; }

    let peer = null, localStream = null, callTimerInterval = null, muted = false;
    let accepted = false, finished = false;
    let ringCtx = null, ringInterval = null, noAnswerTimeout = null, disconnectWatch = null;
    let unsubCallState = null, unsubCandidates = null;
    let activeCallRefPath = null;
    const iceQueue = [];
    const seenCandidates = new Set();

    function initials(s){ return String(s||"?").split(/[ @]/).filter(Boolean).slice(0,2).map(x=>x[0]).join("").toUpperCase(); }
    function formatDuration(seconds){
      const total=Math.max(0,Math.floor(Number(seconds)||0));
      const h=Math.floor(total/3600), m=Math.floor((total%3600)/60), s=total%60;
      return h>0 ? `${h}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}` : `${m}:${String(s).padStart(2,'0')}`;
    }
    function setState(text){ const el=$('callState'); if(el) el.textContent=text; }

    /* ---------- Sonneries (WebAudio, sans fichier externe) ---------- */
    function toneAt(freq, duration, delay=0){
      if(!ringCtx) return;
      try{
        const osc=ringCtx.createOscillator(), gain=ringCtx.createGain();
        osc.type='sine'; osc.frequency.value=freq;
        osc.connect(gain); gain.connect(ringCtx.destination);
        const t=ringCtx.currentTime+delay;
        gain.gain.setValueAtTime(0.0001,t);
        gain.gain.exponentialRampToValueAtTime(0.18,t+0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001,t+duration);
        osc.start(t); osc.stop(t+duration+0.05);
      }catch{}
    }
    function startRinging(kind){
      stopRinging();
      try{ ringCtx=new (window.AudioContext||window.webkitAudioContext)(); }catch{ ringCtx=null; return; }
      if(ringCtx.state==='suspended') ringCtx.resume().catch(()=>{});
      const pattern=()=>{
        if(kind==='incoming'){ toneAt(784,0.4,0); toneAt(784,0.4,0.55); }
        else{ toneAt(440,0.85,0); toneAt(480,0.85,0); }
      };
      pattern();
      ringInterval=setInterval(pattern, kind==='incoming'?2000:2600);
    }
    function stopRinging(){ if(ringInterval){ clearInterval(ringInterval); ringInterval=null; } }

    /* ---------- Audio distant ---------- */
    function attachRemoteAudio(stream){
      const audio=$('remoteAudio');
      audio.srcObject=stream;
      audio.play().catch(()=>{});
    }

    /* ---------- Candidats ICE bufferisés (compat mobile) ---------- */
    function queueIce(key, candidate){
      if(!candidate || seenCandidates.has(key)) return;
      seenCandidates.add(key);
      iceQueue.push(candidate);
      drainIce();
    }
    function drainIce(){
      while(iceQueue.length && peer && peer.remoteDescription){
        const candidate=iceQueue.shift();
        peer.addIceCandidate(new RTCIceCandidate(candidate)).catch(()=>{});
      }
    }
    function watchCandidates(candidatePath){
      if(unsubCandidates){ try{ unsubCandidates(); }catch{} }
      unsubCandidates=onValue(dbRef(rtdb,candidatePath), snap=>{
        snap.forEach(child=>queueIce(child.key, child.val()));
      });
    }

    /* ---------- Connexion ---------- */
    function createPeer(){
      peer=new RTCPeerConnection({iceServers:[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}]});
      peer.ontrack=e=>attachRemoteAudio(e.streams[0]);
      peer.onconnectionstatechange=()=>{
        if(!peer) return;
        if(peer.connectionState==='connected'){
          stopRinging();
          setState('En communication');
          startTimer();
          const audio=$('remoteAudio'); audio.play().catch(()=>{});
        }else if(peer.connectionState==='failed'){
          finishCall('Connexion perdue', true);
        }
      };
      peer.oniceconnectionstatechange=()=>{
        if(!peer) return;
        const state=peer.iceConnectionState;
        if(state==='failed'){ finishCall('Connexion perdue', true); return; }
        if(state==='disconnected'){
          if(disconnectWatch) return;
          disconnectWatch=setTimeout(()=>{ disconnectWatch=null; if(peer && peer.iceConnectionState==='disconnected') finishCall('Connexion perdue', true); },10000);
        }else if(disconnectWatch){ clearTimeout(disconnectWatch); disconnectWatch=null; }
      };
      return peer;
    }
    async function ensureLocalStream(){
      if(!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
        throw new Error('Micro non supporté par ce navigateur');
      }
      localStream=await navigator.mediaDevices.getUserMedia({audio:true});
      localStream.getAudioTracks().forEach(t=>t.enabled=!muted);
      return localStream;
    }

    /* ---------- Minuteur ---------- */
    function startTimer(){
      if(callTimerInterval) return;
      const startedAt=Date.now();
      callTimerInterval=setInterval(()=>{ const el=$('callTimer'); if(el) el.textContent=formatDuration((Date.now()-startedAt)/1000); },500);
    }
    function stopTimer(){ if(callTimerInterval){ clearInterval(callTimerInterval); callTimerInterval=null; } }

    /* ---------- Suivi de l'état de l'appel dans la base ---------- */
    function watchCallState(base, isCaller){
      if(unsubCallState){ try{ unsubCallState(); }catch{} }
      unsubCallState=onValue(dbRef(rtdb,base), async snap=>{
        if(finished) return;
        const d=snap.val();
        if(!d){ finishCall('Appel terminé', false); return; }
        if(d.status==='declined'){ finishCall(isCaller?'Appel refusé':'Appel terminé', false); return; }
        if(d.status==='ended'){ finishCall('Appel terminé', false); return; }
        if(isCaller && d.answer && !accepted && peer && !peer.currentRemoteDescription){
          accepted=true;
          stopRinging();
          setState('Connexion…');
          try{
            await peer.setRemoteDescription(new RTCSessionDescription(d.answer));
            drainIce();
          }catch(e){ console.error('setRemoteDescription', e); }
        }
      });
    }
    function watchIncomingWhileRinging(base){
      if(unsubCallState){ try{ unsubCallState(); }catch{} }
      unsubCallState=onValue(dbRef(rtdb,base), snap=>{
        if(finished || accepted) return;
        const d=snap.val();
        if(!d || (d.status && d.status!=='ringing')) finishCall('Appel manqué', false);
      });
    }

    /* ---------- Fin d'appel ---------- */
    function cleanupPeer(){
      if(peer){ try{ peer.close(); }catch{} peer=null; }
      if(localStream){ localStream.getTracks().forEach(t=>t.stop()); localStream=null; }
    }
    function finishCall(reason, markEnded){
      if(finished) return;
      finished=true;
      stopRinging(); stopTimer();
      if(noAnswerTimeout){ clearTimeout(noAnswerTimeout); noAnswerTimeout=null; }
      if(disconnectWatch){ clearTimeout(disconnectWatch); disconnectWatch=null; }
      if(unsubCallState){ try{ unsubCallState(); }catch{} unsubCallState=null; }
      if(unsubCandidates){ try{ unsubCandidates(); }catch{} unsubCandidates=null; }
      cleanupPeer();
      setState(reason||'Appel terminé');
      $('callAvatar').classList.remove('ringing');
      $('answerCall').classList.add('hidden');
      $('muteCall').classList.add('hidden');
      $('hangupCall').classList.add('hidden');
      const writeStatus=(async()=>{
        try{
          if(markEnded && activeCallRefPath) await dbSet(dbRef(rtdb,`calls/${activeCallRefPath}/status`),'ended');
        }catch{}
      })();
      sessionStorage.removeItem('activeCallRef');
      sessionStorage.removeItem('callSession');
      Promise.race([writeStatus, new Promise(resolve=>setTimeout(resolve,900))])
        .finally(()=>{ setTimeout(()=>{ window.location.href='index.html'; },1100); });
    }

    async function hangup(){
      if(finished) return;
      const wasIncoming=!!(session && session.mode==='incoming');
      const declinedBeforeAnswer=wasIncoming && !accepted && !!session.callId;
      try{
        if(activeCallRefPath){
          if(declinedBeforeAnswer){
            const snap=await dbGet(dbRef(rtdb,`calls/${activeCallRefPath}`));
            if(snap.exists()) await dbSet(dbRef(rtdb,`calls/${activeCallRefPath}/status`),'declined');
          }else{
            await dbSet(dbRef(rtdb,`calls/${activeCallRefPath}/status`),'ended');
          }
        }
      }catch(e){ console.error(e); }
      finishCall(declinedBeforeAnswer?'Appel refusé':'Appel terminé', false);
    }

    /* ---------- Appel sortant ---------- */
    async function startOutgoing(convId, calleeId){
      try{
        setState('Accès au microphone…');
        await ensureLocalStream();
        createPeer();
        localStream.getTracks().forEach(t=>peer.addTrack(t, localStream));

        const callId=push(dbRef(rtdb,`calls/${convId}`)).key;
        const base=`calls/${convId}/${callId}`;
        activeCallRefPath=`${convId}/${callId}`;
        sessionStorage.setItem('activeCallRef', activeCallRefPath);

        peer.onicecandidate=e=>{ if(e.candidate) dbSet(push(dbRef(rtdb,`${base}/offerCandidates`)), e.candidate.toJSON()).catch(()=>{}); };

        const offer=await peer.createOffer();
        await peer.setLocalDescription(offer);
        await dbSet(dbRef(rtdb,base),{
          callerId: session.meId,
          callerName: session.meName,
          callerEmail: session.meName,
          calleeId: calleeId||null,
          offer:{ type: offer.type, sdp: offer.sdp },
          status:'ringing',
          createdAt: Date.now()
        });
        onDisconnect(dbRef(rtdb,base)).remove();

        watchCallState(base, true);
        watchCandidates(`${base}/answerCandidates`);

        setState('Sonnerie…');
        $('callAvatar').classList.add('ringing');
        startRinging('outgoing');

        noAnswerTimeout=setTimeout(()=>{ if(!accepted) finishCall('Pas de réponse', false); },60000);
      }catch(e){
        console.error(e);
        finishCall('Impossible de démarrer l’appel : '+(e.message||e), false);
      }
    }

    /* ---------- Appel entrant ---------- */
    async function acceptIncoming(){
      if(finished || accepted) return;
      accepted=true;
      stopRinging();
      $('answerCall').classList.add('hidden');
      try{
        setState('Accès au microphone…');
        await ensureLocalStream();
        createPeer();
        localStream.getTracks().forEach(t=>peer.addTrack(t, localStream));

        const convId=session.activeId, callId=session.callId;
        const base=`calls/${convId}/${callId}`;
        activeCallRefPath=`${convId}/${callId}`;
        sessionStorage.setItem('activeCallRef', activeCallRefPath);

        peer.onicecandidate=e=>{ if(e.candidate) dbSet(push(dbRef(rtdb,`${base}/answerCandidates`)), e.candidate.toJSON()).catch(()=>{}); };

        const snap=await dbGet(dbRef(rtdb,base));
        const data=snap.val()||{};
        if(!data.offer){ finishCall('Appel introuvable — l’appelant a peut-être raccroché.', false); return; }

        await peer.setRemoteDescription(new RTCSessionDescription(data.offer));
        drainIce();

        const answer=await peer.createAnswer();
        await peer.setLocalDescription(answer);
        await dbSet(dbRef(rtdb,`${base}/answer`),{ type: answer.type, sdp: answer.sdp });
        await dbSet(dbRef(rtdb,`${base}/status`),'active');

        watchCallState(base, false);
        watchCandidates(`${base}/offerCandidates`);
        drainIce();
        setState('Connexion…');
      }catch(e){
        console.error(e);
        finishCall('Impossible d’accepter l’appel : '+(e.message||e), false);
      }
    }

    function toggleMute(){
      muted=!muted;
      if(localStream) localStream.getAudioTracks().forEach(t=>t.enabled=!muted);
      $('muteCall').textContent=muted?'🔇':'🎙';
      $('muteCall').title=muted?'Réactiver le micro':'Couper le micro';
      if(!finished) setState(muted?'Micro coupé':'Micro réactivé');
    }

    async function init(){
      await ensureAnonymousAuth();
      $('hangupCall').onclick=hangup;
      $('muteCall').onclick=toggleMute;
      $('backLink').onclick=e=>{ e.preventDefault(); if(!finished) hangup(); else window.location.href='index.html'; };
      document.addEventListener('click',()=>{
        if(ringCtx && ringCtx.state==='suspended') ringCtx.resume().catch(()=>{});
        const audio=$('remoteAudio'); if(audio && audio.srcObject) audio.play().catch(()=>{});
      },true);

      if(!session || (session.mode!=='incoming' && session.mode!=='outgoing')){
        setState("Aucune session d'appel.");
        $('answerCall').classList.add('hidden');
        $('muteCall').classList.add('hidden');
        $('hangupCall').classList.add('hidden');
        return;
      }

      if(session.mode==='outgoing'){
        const peerName=session.peerName || session.title || 'contact';
        $('callTitle').textContent=`Appel vers ${peerName}`;
        $('callAvatar').textContent=initials(peerName);
        $('answerCall').classList.add('hidden');
        startOutgoing(session.activeId, session.calleeId||null);
      }else{
        const callerName=session.callerName || session.callerEmail || 'un contact';
        $('callTitle').textContent=`Appel de ${callerName}`;
        $('callAvatar').textContent=initials(callerName);
        if(session.callId && session.activeId){
          activeCallRefPath=`${session.activeId}/${session.callId}`;
          setState(`Appel entrant de ${callerName}…`);
          $('callAvatar').classList.add('ringing');
          startRinging('incoming');
          if(navigator.vibrate){ try{ navigator.vibrate([300,150,300]); }catch{} }
          watchIncomingWhileRinging(`calls/${session.activeId}/${session.callId}`);
          $('answerCall').onclick=acceptIncoming;
        }else{
          setState("Session d'appel invalide.");
          $('answerCall').classList.add('hidden');
          $('muteCall').classList.add('hidden');
        }
      }
    }

    window.addEventListener('beforeunload',()=>{
      if(!finished && activeCallRefPath){
        try{ dbSet(dbRef(rtdb,`calls/${activeCallRefPath}/status`),'ended'); }catch{}
      }
    });

    init();

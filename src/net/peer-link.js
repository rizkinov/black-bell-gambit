/* ============================================================================
 * The connection between two players. The same file is in every Legend Arcade
 * game: change it in one, copy it to the others.
 *
 * One player always offers, the other always answers. Session details travel
 * through /api/versus signal lists. Two channels: 'evt' (ordered, reliable,
 * every gameplay event) and 'pos' (unordered, lossy, presence and pings).
 *
 * The link looks after itself. Both sides ping all the time, so a dead line is
 * noticed in under two seconds. First it looks for a new route under the same
 * connection, then it builds a new one, for as long as the match lasts. The
 * game only hears onClose and onOpen, and both players always hear them.
 * With `awake`, a player who looks at another tab counts as away too.
 *
 * It also owns the shared clock: the answering side's clock is the truth.
 * ==========================================================================*/
const TIMING={
  tick:200,beat:400,
  quiet:1700,      // nothing heard for this long: the line is down
  restart:6000,    // a new route may take this long
  attempt:11000,   // a new connection may take this long
  rebuild:1500,    // never build two closer together
  renew:4000,      // the answering side asks for an offer this often
  sync:1300,       // the first clock measurement may take this long
  poll:700,lazyPoll:2000,
  slow:20000,      // tell the player that it takes long
  patient:60000,   // after this, look and build less often
  ice:600000,      // relay passwords are asked for again after this
}
const STUN=[{urls:'stun:stun.l.google.com:19302'}]
const pause=ms=>new Promise(r=>setTimeout(r,ms))

// The matchmaking server. A call that hangs on a dead line must not hold up
// the next one.
export class Net{
  async call(action,data={}){
    const stop=new AbortController(),timer=setTimeout(()=>stop.abort(),9000)
    try{
      const r=await fetch('/api/versus',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action,...data}),signal:stop.signal})
      const d=await r.json().catch(()=>({}))
      if(!r.ok){const e=new Error(d.error||'net');e.code=d.error;throw e}
      return d
    }finally{clearTimeout(timer)}
  }
}

// Browsers slow the timers of a hidden tab down. A worker keeps its pace.
export function ticker(fn,ms){
  let worker=null,timer=null
  try{
    const url=URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`],{type:'text/javascript'}))
    worker=new Worker(url)
    worker.onmessage=fn
    worker.onerror=()=>{worker.terminate();worker=null;timer??=setInterval(fn,ms)}
  }catch(_){timer=setInterval(fn,ms)}
  return ()=>{if(worker){worker.onerror=null;worker.terminate()}clearInterval(timer)}
}

const links=new Set()
if(typeof addEventListener==='function'&&typeof document!=='undefined'){
  // Hang up, so the other player knows at once.
  addEventListener('pagehide',()=>{for(const l of links)l._drop()})
  addEventListener('pageshow',e=>{if(e.persisted&&links.size)location.reload()})
  for(const [target,type] of [[document,'visibilitychange'],[window,'online']])
    target.addEventListener(type,()=>{for(const l of links){l._pinged=-Infinity;l._tick()}})
}

export class RTCLink{
  // `peer` is the other player's index in rooms with more than two.
  constructor(net,roomId,token,{offers,awake=false,peer=null,timing,Peer,now,hidden}={}){
    Object.assign(this,{net,roomId,token,offers,awake,peerIdx:peer})
    this.timing={...TIMING,...timing}
    this._Peer=Peer||globalThis.RTCPeerConnection
    this._now=now||(()=>performance.now())
    this._hidden=hidden||(()=>typeof document!=='undefined'&&document.hidden)
    this.open=false
    this.away=false      // the other player's page is hidden
    this.offset=0
    this.rtt=0
    this.onOpen=this.onClose=this.onSlow=this.onMessage=null
    this._cursor=0
    this._head=''
    this._out=[]
    this._dead=true
    this._tries=0
    this._reset()
  }
  sharedNow(){return this._now()+this.offset}
  // How long the other player has been out of reach.
  get downFor(){return this.open||!this._downAt?0:this._now()-this._downAt}

  // Also "try again now".
  connect(){
    const t=this._now()
    this._since=t
    this._slow=false
    this._downAt||=t
    if(this._dead){
      this._dead=false
      links.add(this)
      this._stop=ticker(()=>this._tick(),this.timing.tick)
    }
    this._built=this._asked=-Infinity
    this._tick()
  }
  // `last` still gets out: a connection that closes at once swallows it.
  close(last){
    const said=last&&this._wired()
    if(said)this.send(last)
    this._dead=true
    links.delete(this)
    this._stop?.();this._stop=null
    this._out.length=0
    this.open=false
    if(said)setTimeout(()=>{if(this._dead)this._drop()},400)
    else this._drop()
  }

  /* ---------- the watch ---------- */
  _tick(){
    if(this._dead)return
    const t=this._now(),T=this.timing
    if(this._wired())this._ping(t)
    if(!this._ready&&this._syncing&&t-this._syncing>T.sync)this._ready=true
    this._update()
    if(this._sound)return
    const patient=t-this._since>T.patient
    if(!this._slow&&t-this._since>T.slow){this._slow=true;this.onSlow?.()}
    if(t-this._polled>=(patient?T.lazyPoll:T.poll))this._poll()
    const alive=this.pc&&!['failed','closed'].includes(this.pc.connectionState)&&!this._hungUp
    if(!this.offers){
      // Without a connection, or with one that says nothing: ask for an offer.
      const wait=alive?this._ready?T.quiet:T.attempt:0
      if(t-Math.max(this._built,this._heard)>wait&&t-this._asked>=T.renew){
        this._asked=t
        if(this._epoch)this._sig({kind:'renew',epoch:alive?this._epoch:null})
      }
      return
    }
    // Somebody who is back asks for an offer, so there is no hurry after a while.
    if(t-this._built<(patient?T.attempt*3:T.rebuild))return
    if(!alive)this._build()
    else if(!this._ready){if(t-this._built>T.attempt)this._build()}
    else if(!this._restarted)this._restart()
    else if(t-this._restarted>T.restart)this._build()
  }
  _wired(){return this.evt?.readyState==='open'&&this.pos?.readyState==='open'}
  // The line works, in both directions.
  get _sound(){return this._ready&&this._wired()&&this._now()-this._heard<=this.timing.quiet&&!this._deaf}
  _update(){
    const sound=this._sound
    if(sound){this._restarted=0;this._since=this._now()}
    this._setOpen(sound&&!(this.awake&&(this.away||this._hidden())))
  }
  _setOpen(on){
    if(on===this.open)return
    this.open=on
    if(on){
      this._tries=0
      this._downAt=0
      this.onOpen?.()
      for(const m of this._early.splice(0))this.onMessage?.(m,this)
    }else{
      this._downAt=this._since=this._now()
      this._slow=false
      this.onClose?.()
    }
  }

  /* ---------- building ---------- */
  _reset(){
    this._epoch=null
    this._rev=0
    this._ready=this._hungUp=this._deaf=false
    this._syncing=this._restarted=0
    this._built=this._asked=this._polled=this._heard=this._pinged=-Infinity
    this._pings=new Map()
    this._samples=[]
    this._early=[]
    this._waiting=[]
  }
  _drop(){
    const {pc}=this
    this.pc=this.evt=this.pos=null
    try{pc?.close()}catch(_){}
  }
  async _servers(){
    const ice=RTCLink.ice
    if(ice&&Date.now()-ice.at<this.timing.ice)return ice.servers
    try{
      const d=await this.net.call('ice')
      if(d?.iceServers?.length)RTCLink.ice={servers:d.iceServers,at:Date.now()}
    }catch(_){}
    return RTCLink.ice?.servers||STUN
  }
  // Has the credentials ready before somebody joins.
  warm(){return this._servers()}
  _start(epoch){
    const {_cursor:cursor,_polled:polled,_asked:asked}=this
    this._drop()
    this._reset()
    Object.assign(this,{_cursor:cursor,_polled:polled,_asked:asked,_epoch:epoch,_built:this._now()})
    this._out=this._out.filter(p=>p.kind==='renew')
  }
  _peer(servers,epoch){
    // Every third try goes through the relay only. Some networks let a direct
    // route open and then swallow what is sent along it.
    const turn=servers.some(s=>[s.urls].flat().some(u=>u.startsWith('turn')))
    const forced=typeof location!=='undefined'&&/[?&]relay=1/.test(location.search)
    const pc=this.pc=new this._Peer({iceServers:servers,iceTransportPolicy:forced||turn&&this._tries%3===0?'relay':'all'})
    pc.onicecandidate=e=>{if(pc===this.pc&&e.candidate)this._sig({kind:'ice',epoch,data:e.candidate})}
    pc.onconnectionstatechange=()=>{if(pc===this.pc)this._tick()}
    return pc
  }
  _wire(ch){
    this[ch.label]=ch
    const {pc}=this
    ch.onopen=()=>{
      if(pc!==this.pc||!this._wired()||this._ready)return
      this._heard=this._now()
      if(this.offers){this._syncing=this._now();this._ping(this._syncing)}
      else{this._ready=true;this._update()}
    }
    ch.onclose=()=>{if(pc===this.pc){this._hungUp=true;this._tick()}}
    ch.onmessage=e=>{if(pc===this.pc)this._recv(e.data)}
    if(ch.readyState==='open')ch.onopen()
  }
  async _build(){
    const epoch=Math.random().toString(36).slice(2,10)
    this._start(epoch)
    this._tries++
    const servers=await this._servers()
    if(this._dead||this._epoch!==epoch)return
    try{
      const pc=this._peer(servers,epoch)
      this._wire(pc.createDataChannel('evt'))
      this._wire(pc.createDataChannel('pos',{ordered:false,maxRetransmits:0}))
      await pc.setLocalDescription(await pc.createOffer())
      if(pc===this.pc)this._sig({kind:'offer',epoch,n:0,data:pc.localDescription})
    }catch(_){}
  }
  // A new route under the same connection. What was sent meanwhile still arrives.
  async _restart(){
    const {pc,_epoch:epoch}=this,n=++this._rev
    this._restarted=this._now()
    try{
      await pc.setLocalDescription(await pc.createOffer({iceRestart:true}))
      if(pc===this.pc)this._sig({kind:'offer',epoch,n,data:pc.localDescription})
    }catch(_){if(pc===this.pc)this._hungUp=true}
  }

  /* ---------- signalling ---------- */
  // One request at a time, so everything arrives in the order it was said.
  async _sig(payload){
    this._out.push(payload)
    if(this._sending)return
    this._sending=true
    for(let fails=0;this._out.length&&!this._dead;){
      const batch=this._out.slice(0,12)
      try{
        await this.net.call('signal',{roomId:this.roomId,token:this.token,payloads:batch,...(this.peerIdx!=null&&{to:this.peerIdx})})
        this._out=this._out.filter(p=>!batch.includes(p))
        fails=0
      }catch(e){
        if(['no-room','bad-token','bad-input'].includes(e.code)||++fails>8){this._out=this._out.filter(p=>!batch.includes(p));continue}
        await pause(Math.min(2000,this.timing.poll/4*2**fails))
      }
    }
    this._sending=false
  }
  async _poll(){
    if(this._polling||this._dead)return
    this._polling=true
    this._polled=this._now()
    try{
      const d=await this.net.call('signals',{roomId:this.roomId,token:this.token,cursor:this._cursor,...(this.peerIdx!=null&&{from:this.peerIdx})})
      // The list expires when nobody writes. A new one may already be longer.
      const other=this._cursor>0&&(d.len<this._cursor||(d.head||'')!==this._head)
      this._head=d.head||''
      if(other){this._cursor=0;this._polled=-Infinity}
      else{
        this._cursor=d.cursor
        // After a reload the list holds the whole history. Only the newest counts.
        const last=d.msgs.map(m=>m.kind==='offer'&&!m.n).lastIndexOf(true)
        for(const m of last>0?d.msgs.slice(last):d.msgs)if(!this._dead)await this._signal(m)
      }
    }catch(_){}
    this._polling=false
  }
  async _signal(m){
    try{
      if(m.kind==='offer'&&!this.offers)await this._answer(m)
      else if(m.kind==='answer'&&this.offers){
        const {pc}=this
        if(m.epoch!==this._epoch||!pc)return
        if(pc.signalingState==='have-local-offer'&&(m.n||0)===this._rev){
          await pc.setRemoteDescription(m.data)
          await this._routes(pc)
        }else if(!m.n&&this._now()-this._built>this.timing.rebuild)this._build()   // answered twice: that page is new
      }else if(m.kind==='renew'&&this.offers){
        if(this._now()-this._built<this.timing.rebuild*2)return
        if(m.epoch!==this._epoch)this._build()
        else if(this._ready&&!this._restarted)this._restart()
      }else if(m.kind==='ice'&&m.epoch===this._epoch&&this.pc){
        if(this.pc.remoteDescription)await this.pc.addIceCandidate(m.data)
        else this._waiting.push(m.data)
      }
    }catch(_){}
  }
  async _routes(pc){
    for(const c of this._waiting.splice(0))try{await pc.addIceCandidate(c)}catch(_){}
  }
  async _answer(m){
    let {pc}=this
    if(m.n){
      // A page that has just been loaded cannot carry the old connection on.
      if(m.epoch!==this._epoch||!pc||pc.connectionState==='closed'){this._asked=-Infinity;this._epoch||=m.epoch;return}
      if(m.n<=this._rev)return
      this._rev=m.n
    }else{
      if(m.epoch===this._epoch)return
      this._start(m.epoch)
      this._tries++
      const servers=await this._servers()
      if(this._dead||this._epoch!==m.epoch)return
      pc=this._peer(servers,m.epoch)
      pc.ondatachannel=e=>{if(pc===this.pc)this._wire(e.channel)}
    }
    await pc.setRemoteDescription(m.data)
    await this._routes(pc)
    await pc.setLocalDescription(await pc.createAnswer())
    if(pc===this.pc)this._sig({kind:'answer',epoch:m.epoch,n:m.n||0,data:pc.localDescription})
  }

  /* ---------- talking ---------- */
  _ping(t){
    if(t-this._pinged<(this._ready?this.timing.beat:this.timing.beat/10))return
    this._pinged=t
    const id=(Math.random()*1e9)|0
    this._pings.set(id,t)
    if(this._pings.size>20)this._pings.delete(this._pings.keys().next().value)
    // `h`: how long ago we last heard the other side. It learns that we are deaf.
    this.sendPos({k:'ping',id,h:Math.round(t-this._heard),...(this._hidden()&&{z:1})})
    if(!this._ready)setTimeout(()=>{if(!this._ready&&this._wired())this._ping(this._now())},this.timing.beat/10)
  }
  _recv(raw){
    if(this._dead)return
    let m
    try{m=JSON.parse(raw)}catch(_){return}
    const t=this._heard=this._now()
    if(m.k==='ping'){
      this._deaf=m.h>this.timing.quiet
      this.away=!!m.z
      this.sendPos({k:'pong',id:m.id,tB:t})
    }else if(m.k==='pong'){
      const sent=this._pings.get(m.id)
      if(sent!==undefined){this._pings.delete(m.id);this._measure(t-sent,m.tB-(sent+t)/2)}
    }
    this._update()
    if(m.k==='ping'||m.k==='pong')return
    if(this.open||this._ready&&!this._early.length)this.onMessage?.(m,this)
    else this._early.push(m)
  }
  // The fastest answer of the last few seconds knows the time best.
  _measure(rtt,offset){
    const s=this._samples
    s.push({rtt,offset})
    if(s.length>14)s.shift()
    this.rtt=this.rtt&&this._ready?this.rtt*.8+rtt*.2:rtt
    if(!this.offers)return
    const best=s.reduce((a,b)=>b.rtt<a.rtt?b:a)
    if(!this._ready){
      this.offset=best.offset
      if(s.length>=6){this.rtt=best.rtt;this._ready=true}
    }else this.offset+=(best.offset-this.offset)*.25
  }
  send(o){
    if(this.evt?.readyState==='open')try{this.evt.send(JSON.stringify(o))}catch(_){}
  }
  sendPos(o){
    if(this.pos?.readyState==='open')try{this.pos.send(JSON.stringify(o))}catch(_){}
  }
}

/* ============================================================================
 * After every connection both players must agree on one state, or the match
 * falls apart: a point that counts on one screen only, two players who both
 * wait for a serve.
 *
 * The answering player decides. Every message of the game carries the number
 * of the last agreement, so what was said before it no longer counts. The game
 * is on hold until `settled`.
 *
 *   mine()       this side's state, small and plain
 *   pick(a,b)    the one that is right, `a` on a tie
 *   apply(state) go on from there
 * ==========================================================================*/
export class Accord{
  constructor(link,{first,mine,pick,apply}){
    Object.assign(this,{link,first,mine,pick,apply,n:0,settled:false,_told:false})
  }
  open(){if(this.first)this.link.send({k:'tell'});else this._tell()}
  close(){this.settled=this._told=false}
  // Something does not fit, or a new match begins: agree again.
  again(){
    if(!this.link.open)return
    this.settled=false
    this.open()
  }
  send(m){this.link.send({...m,y:this.n})}
  // Does this message belong to the game as it is now?
  take(m){
    if(m.k==='tell'){if(!this.first&&(this.settled||!this._told))this._tell()}
    else if(m.k==='mine'){
      if(!this.first)return false
      const s=this.pick(this.mine(),m.s)
      this.n=Math.max(this.n,m.n)+1
      this.link.send({k:'agreed',n:this.n,s})
      this._settle(s)
    }else if(m.k==='agreed'){
      if(this.first||!this._told)return false
      this.n=m.n
      this._settle(m.s)
    }else return this.settled&&m.y===this.n
    return false
  }
  _tell(){
    this.settled=false
    this._told=true
    this.link.send({k:'mine',n:this.n,s:this.mine()})
  }
  _settle(s){this.settled=true;this.apply(s)}
}

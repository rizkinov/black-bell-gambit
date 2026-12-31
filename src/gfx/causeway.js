import { SURFACE_Y } from './board.js';
import * as THREE from '../../vendor/three.module.js';

/* The bell the game is named after: cast, cracked, fallen. */
function bell(T, { body, glow, r = 2.0, h = 3.5 }) {
  const G = new T.Group(), P = [[.02, 1], [.30, .995], [.42, .96], [.50, .88], [.54, .74], [.58, .56], [.65, .38], [.76, .22], [.90, .10], [1.0, .03], [1.0, 0], [.93, 0], [.84, .08], [.70, .22], [.58, .40], [.51, .60], [.46, .80], [.30, .93], [.02, .95]].map(([a, b]) => new T.Vector2(a * r, b * h));
  const g = new T.LatheGeometry(new T.CatmullRomCurve3(P.map(p => new T.Vector3(p.x, p.y, 0))).getPoints(48).map(v => new T.Vector2(Math.max(.01, v.x), v.y)), 48);
  const m = new T.Mesh(g, body); m.castShadow = m.receiveShadow = true; G.add(m);
  for (const [y, k] of [[.13, .885], [.17, .845], [.47, .625], [.51, .61], [.80, .535]]) { const t = new T.Mesh(new T.TorusGeometry(k * r, .035, 8, 72), body); t.rotation.x = Math.PI / 2; t.position.y = y * h; G.add(t); }
  for (const a of [-1, 0, 1]) { const t = new T.Mesh(new T.TorusGeometry(.24, .075, 8, 20), body); t.position.set(0, h + .12, 0); t.rotation.y = a * 1.05; t.castShadow = true; G.add(t); }
  // The crack: a jagged ribbon laid on the skin, light behind it
  const at = y => { let b = P[0].x; for (let i = 0; i < 9; i++) { const a = P[i + 1], c = P[i]; if (y <= c.y && y >= a.y) { b = c.x + (a.x - c.x) * ((c.y - y) / Math.max(.001, c.y - a.y)); break; } } return b; };
  const v = [], N = 26; for (let i = 0; i <= N; i++) { const y = h * (.02 + .66 * i / N), w = .085 * (1 - i / N) ** .7 + .008, a = Math.PI / 2 + Math.sin(i * 2.1) * .045 + Math.sin(i * 5.3) * .03 - .22 + i * .012, R = at(y) + .02; for (const s of [-1, 1]) { const q = a + s * w / R; v.push(Math.cos(q) * R, y, Math.sin(q) * R); } }
  const c = new T.BufferGeometry(); c.setAttribute('position', new T.Float32BufferAttribute(v, 3)); const ix = []; for (let i = 0; i < N; i++) { const a = i * 2; ix.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } c.setIndex(ix);
  const cm = new T.Mesh(c, glow); G.add(cm); G.userData.crack = cm; return G;
}
/* Mist that moves. `floor` lies flat; fades with distance from the board so play stays clear. */
function mist(T, { w = 90, h = 90, y = -2.2, color = 0x9fb8e8, k = .6, scale = .12, clear = 0 }) {
  const m = new T.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { c: { value: new T.Color(color) }, t: { value: 0 }, k: { value: k }, s: { value: scale }, q: { value: clear } },
    vertexShader: 'varying vec3 W; void main(){ vec4 w = modelMatrix*vec4(position,1.); W = w.xyz; gl_Position = projectionMatrix*viewMatrix*w; }',
    fragmentShader: `varying vec3 W; uniform vec3 c; uniform float t, k, s, q; float H(vec2 p){ return fract(sin(dot(p, vec2(127.1,311.7)))*43758.5453); } float n(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(H(i),H(i+vec2(1,0)),f.x),mix(H(i+vec2(0,1)),H(i+vec2(1,1)),f.x),f.y); }
      float f(vec2 p){ return n(p)*.5+n(p*2.03+7.)*.27+n(p*4.1+3.)*.15+n(p*8.3)*.08; }
      void main(){ vec2 p = W.xz*s; float r = max(abs(W.x), abs(W.z)); if(r < q) discard; float a = f(p + vec2(t*.030, t*.012) + f(p*1.7 - t*.02)*.9); a = smoothstep(.34, .78, a); if(q > 0.) a *= smoothstep(q, q + 3.5, r); a *= 1. - smoothstep(26., 44., length(W.xz)); gl_FragColor = vec4(c * (.72 + .5*a), a * k); }` });
  const o = new T.Mesh(new T.PlaneGeometry(w, h), m); o.rotation.x = -Math.PI / 2; o.position.y = y; o.renderOrder = 4; return o;
}

// The two armies keep distinct colours at board distance. The brass inlay
// follows the feet and stays on the stone when a knight is in the air.
const HOUSES = [new THREE.Color(0x84edff), new THREE.Color(0xff953e)];
const matrix = new THREE.Matrix4();
const colour = new THREE.Color();
const target = new THREE.Vector3();

function dress(piece) {
  const tint = HOUSES[piece.side];
  const u = piece.uniforms;
  u.uAlbedoLift.value = piece.side ? 3.95 : 4.4;
  u.uFaction.value.copy(tint);
  u.uFactionGrade.value = .46;
  u.uRim.value = .77;
  u.uRimColor.value.copy(tint);
  u.uEmissiveGain.value = 2.4;
  piece.material.roughness = .48;
}

function backdrop(scene) {
  // A thin horizon of spires, batched into a single draw.
  const forms = new THREE.InstancedMesh(new THREE.BoxGeometry(),
    new THREE.MeshBasicMaterial({color:0x101a31}), 36);
  for (let i=0;i<36;i++) {
    const width = 1.6+Math.cos(i*11.1), height = 7+6*Math.sin(i*3.7);
    matrix.makeScale(width,height,width);
    matrix.setPosition((i-18)*2.4,height*.5-1,-31-4*Math.cos(i*7));
    forms.setMatrixAt(i,matrix);
  }
  scene.add(forms);
  const sky = new THREE.Mesh(new THREE.SphereGeometry(84,32,16),
    new THREE.ShaderMaterial({
      depthWrite:false,side:THREE.BackSide,
      vertexShader:`
        varying vec3 v;
        void main() {
          v = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.);
        }`,
      fragmentShader:`
        varying vec3 v;
        void main() {
          vec3 d = normalize(v);
          float halo = max(dot(d,normalize(vec3(.37,.28,-1.))),0.);
          vec3 c = mix(vec3(.16,.25,.41),vec3(.004,.012,.046),smoothstep(0.,.52,d.y));
          c += vec3(.34,.52,.95) * pow(halo,72.) + vec3(1.4)*smoothstep(.9971,.9975,halo);
          gl_FragColor=vec4(c,1.);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`
    }));
  sky.renderOrder=-4;
  scene.add(sky);
}

export class Causeway {
  constructor({ renderer, scene, arena, factory, post, settings }) {
    this.factory=factory;
    this.reduced=matchMedia('(prefers-reduced-motion: reduce)');
    this.at=-10;
    this.time=0;
    this.origin=new THREE.Vector3();
    this.title=false;
    renderer.toneMappingExposure=1.12;
    Object.assign(post.params, {
      bloomStrength:.48, bloomThreshold:1.09, vignette:.42, grain:.09,
      aberration:.035, desaturate:.04, contrast:1.06, lift:-.002
    });
    scene.background=new THREE.Color(0x070e1d);
    scene.fog=new THREE.FogExp2(0x23395a,.021);
    scene.traverse(light=>{
      if(light.isAmbientLight) {
        light.color.set(0x84a3dc);light.intensity=.97;
      }
      if(light.isHemisphereLight) {
        light.color.set(0x8db1ee);light.groundColor.set(0x644036);light.intensity=1.02;
      }
    });
    arena.keyLight.color.set(0xd9ebff);
    arena.keyLight.intensity=3.65;
    arena.keyLight.position.set(-7,13,3);
    arena.backLight.color.set(0x8ebaff);
    arena.backLight.intensity=2.28;
    arena.backLight.position.set(5,8,-10);
    for(const l of arena.rimLights)l.intensity=4;
    const pale = new THREE.Color(0x89a3c5), dark = new THREE.Color(0x1c3451);
    for(let i=0;i<64;i++){
      const light = ((i&7)+(i>>3))&1;
      const tint = colour.copy(light?pale:dark).multiplyScalar(6.1+.45*Math.sin(7*i));
      arena.tiles.setColorAt(i,tint);
    }
    arena.tiles.instanceColor.needsUpdate=true;
    arena.tiles.material.roughness=.7;
    const deck=arena.group.children.find(o=>o.isMesh && Math.abs(o.position.y+.26)<.01);
    if(deck)deck.material.color.set(0x859dc1).multiplyScalar(2.85);
    // The centre sconces crossed the silhouette of the crack in the opening shot.
    for(const sconce of arena.sconces){
      if(sconce.pos.x===0)sconce.light.parent.visible=false;
    }
    backdrop(scene);

    this.crack = new THREE.MeshBasicMaterial({color:new THREE.Color(4,1.32,.41),side:THREE.DoubleSide});
    this.bell = bell(THREE,{
      body:new THREE.MeshStandardMaterial({color:0x384f69,metalness:.45,roughness:.49}),
      glow:this.crack,r:2.42,h:4.78
    });
    this.bell.position.set(.65,-.24,-10.8);
    this.bell.rotation.set(-.073,.08,.23);
    scene.add(this.bell);
    this.mist=mist(THREE,{y:.03,color:0x7ca1dd,k:.40,scale:.26,clear:4.45});
    this.mist.visible=settings.quality!=='low';
    scene.add(this.mist);
    const geo=new THREE.RingGeometry(.346,.374,36);
    geo.rotateX(-Math.PI/2);
    this.inlay=new THREE.InstancedMesh(geo,new THREE.MeshBasicMaterial({
      transparent:true,depthWrite:false,blending:THREE.AdditiveBlending,opacity:.8
    }),32);
    this.inlay.frustumCulled=false;
    this.inlay.renderOrder=3;
    scene.add(this.inlay);
    factory.onCreate=dress;
  }

  strike(position,side) {
    this.origin.copy(position);
    this.at=this.time;
    this.side=side;
  }

  update(t,cam,title) {
    this.time=t;
    const quiet=this.reduced.matches;
    const age=t-this.at;
    const wave=quiet?0:Math.exp(-2.7*age);
    const flicker=quiet?0:.12*Math.sin(t*3.2)+.07*Math.sin(t*6.8);
    this.crack.color.setRGB(4.2+wave*7+flicker,1.33+wave*2,.4+wave);
    this.bell.rotation.z=.23+Math.sin(age*12)*wave*.038;
    this.mist.material.uniforms.t.value=quiet?0:t;
    const pieces=this.factory.rigs;
    let n=0;
    for(const p of pieces){
      if(p.isCorpse || !p.root.visible)continue;
      if(title!==this.title || title)p.badge.visible=!title;
      if(n===this.inlay.instanceMatrix.count)break;
      const {x,z}=p.root.position;
      const dt=age-.081*Math.hypot(x-this.origin.x,z-this.origin.z);
      const echo=quiet || dt<0 || dt>.4?0:Math.sin(dt*Math.PI/.4)**2;
      const k=1+echo*.144;
      matrix.makeScale(k,1,k).setPosition(x,SURFACE_Y+.017,z);
      this.inlay.setMatrixAt(n,matrix);
      colour.copy(HOUSES[p.side]).multiplyScalar(.9+echo*1.8);
      if(echo)colour.lerp(HOUSES[this.side],echo*.35);
      this.inlay.setColorAt(n++,colour);
    }
    this.inlay.count=n;
    this.inlay.instanceMatrix.needsUpdate=true;
    if(n)this.inlay.instanceColor.needsUpdate=true;
    // The normal camera rig runs even during the title. Releasing the
    // portrait camera therefore leaves zoom, orientation and input intact.
    if(title) {
      const drift=quiet?0:.21*Math.sin(t*.24);
      const wide=cam.aspect>1.14;
      cam.position.set(-1.15+drift,1.28,.04);
      cam.lookAt(target.set(wide?-2.21:.12,wide?1.25:.55,-4.75));
    }
    this.title=title;
  }
}

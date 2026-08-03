import * as THREE from '../../vendor/three.module.js';

const _warned = new Set();

function warnOnce( key, message ) {

	if ( _warned.has( key ) ) return;
	_warned.add( key );
	console.warn( '[PostFX] ' + message );

}

function clampNum( v, lo, hi, fallback ) {

	const n = typeof v === 'number' && Number.isFinite( v ) ? v : fallback;
	return n < lo ? lo : ( n > hi ? hi : n );

}

const QUALITY = { low: 0, medium: 1, high: 2 };

// Gaussian: 9-tap kernel collapsed to 5 bilinear fetches.
const G_OFF_1 = 1.3846153846;
const G_OFF_2 = 3.2307692308;

const VERT = `
precision highp float;

in vec3 position;
out vec2 vUv;

void main() {

	vUv = position.xy * 0.5 + 0.5;
	gl_Position = vec4( position.xy, 0.0, 1.0 );

}
`;

const FRAG_BRIGHT = `
precision highp float;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDiffuse;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
uniform float uClamp;

void main() {

	// half-texel box downsample: dampens the sparkle that half-float HDR breeds
	vec2 o = uTexel * 0.5;
	vec3 c = texture( tDiffuse, vUv + vec2( o.x, o.y ) ).rgb;
	c += texture( tDiffuse, vUv + vec2( - o.x, o.y ) ).rgb;
	c += texture( tDiffuse, vUv + vec2( o.x, - o.y ) ).rgb;
	c += texture( tDiffuse, vUv + vec2( - o.x, - o.y ) ).rgb;
	c = min( max( c * 0.25, vec3( 0.0 ) ), vec3( uClamp ) );

	float br = max( c.r, max( c.g, c.b ) );
	float knee = uThreshold * uKnee + 1e-4;
	float soft = clamp( br - uThreshold + knee, 0.0, 2.0 * knee );
	soft = soft * soft / ( 4.0 * knee );
	float w = max( soft, br - uThreshold ) / max( br, 1e-4 );

	fragColor = vec4( c * w, 1.0 );

}
`;

const FRAG_BLUR = `
precision highp float;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDiffuse;
uniform vec2 uStep;

void main() {

	vec2 o1 = uStep * ${G_OFF_1.toFixed( 10 )};
	vec2 o2 = uStep * ${G_OFF_2.toFixed( 10 )};

	vec3 c = texture( tDiffuse, vUv ).rgb * 0.2270270270;
	c += ( texture( tDiffuse, vUv + o1 ).rgb + texture( tDiffuse, vUv - o1 ).rgb ) * 0.3162162162;
	c += ( texture( tDiffuse, vUv + o2 ).rgb + texture( tDiffuse, vUv - o2 ).rgb ) * 0.0702702703;

	fragColor = vec4( c, 1.0 );

}
`;

// RawShaderMaterial gets no precision prologue from three, and GLSL ES 3.00
// defaults fragment samplers to lowp — which would crush the HDR fetches.
const FRAG_COMPOSITE = `
precision highp float;
precision highp sampler2D;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D tDiffuse;
#if BLOOM
uniform sampler2D tBloom;
uniform float uBloomStrength;
#endif
uniform vec2 uTexel;
uniform float uTime;
uniform float uGrainPixel;
uniform float uExposure;
uniform float uVignette;
uniform float uGrain;
uniform float uAberration;
uniform float uBlood;
uniform float uDesaturate;
uniform float uContrast;
uniform float uLift;
uniform float uFog;

const vec3 LUMA = vec3( 0.2126, 0.7152, 0.0722 );
const vec3 EMBER = vec3( 1.0, 0.72, 0.46 );
const vec3 ARTERIAL = vec3( 0.50, 0.045, 0.055 );
const vec3 ASH = vec3( 0.55, 0.60, 0.70 );

float vfHash( vec3 p ) {

	p = fract( p * 0.1031 );
	p += dot( p, p.zyx + 31.32 );
	return fract( ( p.x + p.y ) * p.z );

}

vec3 vfEncodeSRGB( vec3 c ) {

	return mix( pow( c, vec3( 0.41666 ) ) * 1.055 - vec3( 0.055 ), c * 12.92, vec3( lessThanEqual( c, vec3( 0.0031308 ) ) ) );

}

vec3 vfDecodeSRGB( vec3 c ) {

	return mix( pow( ( c + 0.055 ) / 1.055, vec3( 2.4 ) ), c / 12.92, vec3( lessThanEqual( c, vec3( 0.04045 ) ) ) );

}

#if TONEMAP == 6
vec3 vfAgxContrast( vec3 x ) {

	vec3 x2 = x * x;
	vec3 x4 = x2 * x2;
	return + 15.5 * x4 * x2
		- 40.14 * x4 * x
		+ 31.96 * x4
		- 6.868 * x2 * x
		+ 0.4298 * x2
		+ 0.1191 * x
		- 0.00232;

}
#endif

// Mirrors three's tonemapping_pars_fragment: the scene lands in an offscreen
// target, so the renderer never applies tone mapping or the output transfer.
vec3 vfToneMap( vec3 color ) {

#if TONEMAP == 1

	return clamp( uExposure * color, 0.0, 1.0 );

#elif TONEMAP == 2

	color *= uExposure;
	return clamp( color / ( vec3( 1.0 ) + color ), 0.0, 1.0 );

#elif TONEMAP == 3

	color *= uExposure;
	color = max( vec3( 0.0 ), color - 0.004 );
	return pow( ( color * ( 6.2 * color + 0.5 ) ) / ( color * ( 6.2 * color + 1.7 ) + 0.06 ), vec3( 2.2 ) );

#elif TONEMAP == 4

	const mat3 ACES_IN = mat3(
		vec3( 0.59719, 0.07600, 0.02840 ),
		vec3( 0.35458, 0.90834, 0.13383 ),
		vec3( 0.04823, 0.01566, 0.83777 ) );
	const mat3 ACES_OUT = mat3(
		vec3( 1.60475, - 0.10208, - 0.00327 ),
		vec3( - 0.53108, 1.10813, - 0.07276 ),
		vec3( - 0.07367, - 0.00605, 1.07602 ) );

	color *= uExposure / 0.6;
	color = ACES_IN * color;
	vec3 a = color * ( color + 0.0245786 ) - 0.000090537;
	vec3 b = color * ( 0.983729 * color + 0.4329510 ) + 0.238081;
	color = ACES_OUT * ( a / b );
	return clamp( color, 0.0, 1.0 );

#elif TONEMAP == 6

	const mat3 SRGB_TO_2020 = mat3(
		vec3( 0.6274, 0.0691, 0.0164 ),
		vec3( 0.3293, 0.9195, 0.0880 ),
		vec3( 0.0433, 0.0113, 0.8956 ) );
	const mat3 REC2020_TO_SRGB = mat3(
		vec3( 1.6605, - 0.1246, - 0.0182 ),
		vec3( - 0.5876, 1.1329, - 0.1006 ),
		vec3( - 0.0728, - 0.0083, 1.1187 ) );
	const mat3 AGX_IN = mat3(
		vec3( 0.856627153315983, 0.137318972929847, 0.11189821299995 ),
		vec3( 0.0951212405381588, 0.761241990602591, 0.0767994186031903 ),
		vec3( 0.0482516061458583, 0.101439036467562, 0.811302368396859 ) );
	const mat3 AGX_OUT = mat3(
		vec3( 1.1271005818144368, - 0.1413297634984383, - 0.14132976349843826 ),
		vec3( - 0.11060664309660323, 1.157823702216272, - 0.11060664309660294 ),
		vec3( - 0.016493938717834573, - 0.016493938717834257, 1.2519364065950405 ) );
	const float AGX_MIN_EV = - 12.47393;
	const float AGX_MAX_EV = 4.026069;

	color *= uExposure;
	color = SRGB_TO_2020 * color;
	color = AGX_IN * color;
	color = max( color, 1e-10 );
	color = log2( color );
	color = ( color - AGX_MIN_EV ) / ( AGX_MAX_EV - AGX_MIN_EV );
	color = clamp( color, 0.0, 1.0 );
	color = vfAgxContrast( color );
	color = AGX_OUT * color;
	color = pow( max( vec3( 0.0 ), color ), vec3( 2.2 ) );
	color = REC2020_TO_SRGB * color;
	return clamp( color, 0.0, 1.0 );

#elif TONEMAP == 7

	const float START_COMPRESSION = 0.8 - 0.04;
	const float DESATURATION = 0.15;

	color *= uExposure;
	float x = min( color.r, min( color.g, color.b ) );
	float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
	color -= offset;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < START_COMPRESSION ) return clamp( color, 0.0, 1.0 );
	float d = 1.0 - START_COMPRESSION;
	float newPeak = 1.0 - d * d / ( peak + d - START_COMPRESSION );
	color *= newPeak / peak;
	float g = 1.0 - 1.0 / ( DESATURATION * ( peak - newPeak ) + 1.0 );
	return clamp( mix( color, vec3( newPeak ), g ), 0.0, 1.0 );

#else

	return color;

#endif

}

void main() {

	vec2 uv = vUv;
	vec2 cc = uv - 0.5;
	float r2 = dot( cc, cc );
	float r = sqrt( r2 );
	float blood = uBlood;

	// radial aberration: nothing at the centre, worst in the corners
	float abPx = ( uAberration + blood * 2.4 ) * r2 * 4.0;
	vec2 dirN = cc * inversesqrt( max( r2, 1e-8 ) );
	vec2 off = dirN * abPx * uTexel;

	vec3 hdr;
	hdr.r = texture( tDiffuse, uv + off ).r;
	hdr.g = texture( tDiffuse, uv ).g;
	hdr.b = texture( tDiffuse, uv - off ).b;

#if BLOOM
	hdr += texture( tBloom, uv ).rgb * ( uBloomStrength * ( 1.0 + blood * 0.35 ) ) * EMBER;
#endif

	// grade in perceptual space so pivots and grain behave like a print
	vec3 col = vfEncodeSRGB( clamp( vfToneMap( hdr ), 0.0, 1.0 ) );

	float lum = dot( col, LUMA );
	vec3 cold = mix( vec3( 0.88, 0.945, 1.08 ), vec3( 1.0 ), smoothstep( 0.12, 0.82, lum ) );
	col = mix( col, vec3( lum ) * cold, uDesaturate );

	col = ( col - 0.44 ) * uContrast + 0.44;
	col += uLift * ( 1.0 - clamp( col, 0.0, 1.0 ) );

	float haze = uFog * ( 0.55 + 0.45 * sin( uTime * 0.63 ) ) * ( 0.3 + 0.7 * r );
	col = mix( col, ASH * ( 0.09 + 0.5 * lum ), clamp( haze * 0.42, 0.0, 1.0 ) );

	col = mix( col, ARTERIAL * ( 0.22 + 1.05 * lum ), clamp( blood * 0.72, 0.0, 1.0 ) );

	float vd = r * 1.42;
	float vig = 1.0 - clamp( uVignette + blood * 0.4, 0.0, 1.6 ) * smoothstep( 0.3, 1.12, vd );
	col *= clamp( vig, 0.0, 1.0 );

	// film grain: triangular PDF, clumped density, ~24 exposures a second
	vec2 px = gl_FragCoord.xy;
	float seed = fract( floor( uTime * 24.0 ) * 0.0173 );
	vec2 cell = floor( px / uGrainPixel );
	float ga = vfHash( vec3( cell, seed ) );
	float gb = vfHash( vec3( cell.yx + 11.7, seed + 0.31 ) );
	float mono = ga - gb;
	float dens = vfHash( vec3( floor( px / ( uGrainPixel * 2.3 ) ), seed + 0.53 ) );
	float chroma = vfHash( vec3( cell + 41.3, seed + 0.77 ) ) - 0.5;
	vec3 gn = ( vec3( mono ) + vec3( chroma, - 0.6 * chroma, 0.35 * chroma ) * 0.5 ) * ( 0.62 + 0.76 * dens );

	float shadowW = mix( 1.0, 0.22, smoothstep( 0.02, 0.7, dot( col, LUMA ) ) );
	col += gn * ( uGrain * 0.115 ) * shadowW;

	col = clamp( col, 0.0, 1.0 );

#if SRGB_OUT == 0
	col = vfDecodeSRGB( col );
#endif

	fragColor = vec4( col, 1.0 );

}
`;

export class PostFX {

	constructor( renderer, scene, camera, opts = {} ) {

		if ( ! renderer || typeof renderer.getDrawingBufferSize !== 'function' ) {

			throw new TypeError( 'PostFX: a THREE.WebGLRenderer is required.' );

		}

		this.renderer = renderer;
		this.scene = scene;
		this.camera = camera;

		this.params = {
			bloomStrength: 0.85,
			bloomThreshold: 0.62,
			bloomRadius: 0.9,
			vignette: 0.85,
			grain: 0.32,
			aberration: 0.9,
			bloodTint: 0,
			desaturate: 0.35,
			contrast: 1.12,
			lift: - 0.02,
			fogPulse: 0,
		};

		this.quality = 'high';

		this._disposed = false;
		this._contextLost = false;
		this._active = false;
		this._blurPasses = 2;

		this._time = 0;
		this._bloodLevel = 0;
		this._bloodDecay = 2.2;

		this._w = 0;
		this._h = 0;
		this._bw = 0;
		this._bh = 0;
		this._syncW = - 1;
		this._syncH = - 1;
		this._dbSize = new THREE.Vector2();
		this._pixelRatio = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;

		this._geometry = new THREE.BufferGeometry();
		this._geometry.setAttribute( 'position', new THREE.BufferAttribute(
			new Float32Array( [ - 1, - 1, 0, 3, - 1, 0, - 1, 3, 0 ] ), 3 ) );

		this._brightUniforms = {
			tDiffuse: { value: null },
			uTexel: { value: new THREE.Vector2( 1, 1 ) },
			uThreshold: { value: this.params.bloomThreshold },
			uKnee: { value: 0.62 },
			uClamp: { value: 48 },
		};

		this._blurUniforms = {
			tDiffuse: { value: null },
			uStep: { value: new THREE.Vector2() },
		};

		this._compositeUniforms = {
			tDiffuse: { value: null },
			tBloom: { value: null },
			uTexel: { value: new THREE.Vector2( 1, 1 ) },
			uTime: { value: 0 },
			uGrainPixel: { value: 1 },
			uExposure: { value: 1 },
			uBloomStrength: { value: this.params.bloomStrength },
			uVignette: { value: this.params.vignette },
			uGrain: { value: this.params.grain },
			uAberration: { value: this.params.aberration },
			uBlood: { value: 0 },
			uDesaturate: { value: this.params.desaturate },
			uContrast: { value: this.params.contrast },
			uLift: { value: this.params.lift },
			uFog: { value: this.params.fogPulse },
		};

		this._brightMat = this._makeMaterial( FRAG_BRIGHT, this._brightUniforms, null );
		this._blurMat = this._makeMaterial( FRAG_BLUR, this._blurUniforms, null );
		this._compositeMat = this._makeMaterial( FRAG_COMPOSITE, this._compositeUniforms, {
			BLOOM: 1,
			TONEMAP: 0,
			SRGB_OUT: 1,
		} );

		this._quad = new THREE.Mesh( this._geometry, this._compositeMat );
		this._quad.frustumCulled = false;
		this._quad.matrixAutoUpdate = false;
		this._quad.matrixWorldAutoUpdate = false;

		this._fsScene = new THREE.Scene();
		this._fsScene.matrixWorldAutoUpdate = false;
		this._fsScene.add( this._quad );

		this._fsCamera = new THREE.OrthographicCamera( - 1, 1, 1, - 1, 0, 1 );
		this._fsCamera.matrixAutoUpdate = false;
		this._fsCamera.matrixWorldAutoUpdate = false;

		this._rtScene = this._makeTarget( 1, 1, true, 0 );
		this._rtBloomA = null;
		this._rtBloomB = null;

		this._onContextLost = () => {

			this._contextLost = true;

		};

		this._onContextRestored = () => {

			this._contextLost = false;
			// three rebuilds its property store on restore; force a full re-sync.
			this._syncW = - 1;
			this._syncH = - 1;

		};

		this._canvas = renderer.domElement || null;

		if ( this._canvas && typeof this._canvas.addEventListener === 'function' ) {

			this._canvas.addEventListener( 'webglcontextlost', this._onContextLost, false );
			this._canvas.addEventListener( 'webglcontextrestored', this._onContextRestored, false );

		}

		const q = opts && typeof opts.quality === 'string' ? opts.quality : 'high';
		this._applyQuality( q in QUALITY ? q : 'high' );

		renderer.getDrawingBufferSize( this._dbSize );
		this._syncW = this._dbSize.x;
		this._syncH = this._dbSize.y;
		this._applyDeviceSize( this._dbSize.x, this._dbSize.y );
		this._syncOutputDefines();

	}

	// ---------------------------------------------------------------- public

	setSize( w, h, pixelRatio ) {

		if ( this._disposed ) return;

		const pr = ( typeof pixelRatio === 'number' && Number.isFinite( pixelRatio ) && pixelRatio > 0 )
			? pixelRatio
			: ( typeof this.renderer.getPixelRatio === 'function' ? this.renderer.getPixelRatio() : 1 );

		let dw = Math.floor( w * pr );
		let dh = Math.floor( h * pr );

		if ( ! Number.isFinite( dw ) || ! Number.isFinite( dh ) || dw < 1 || dh < 1 ) {

			this.renderer.getDrawingBufferSize( this._dbSize );
			dw = this._dbSize.x;
			dh = this._dbSize.y;

		}

		this._pixelRatio = pr;
		this._applyDeviceSize( dw, dh );

		// remember the drawing buffer as it stands so render() only re-syncs on a real change
		this.renderer.getDrawingBufferSize( this._dbSize );
		this._syncW = this._dbSize.x;
		this._syncH = this._dbSize.y;

	}

	setQuality( q ) {

		if ( this._disposed ) return;

		if ( typeof q !== 'string' || ! ( q in QUALITY ) ) {

			warnOnce( 'quality', 'setQuality: unknown quality "' + q + '", ignored.' );
			return;

		}

		if ( q === this.quality ) return;

		this._applyQuality( q );

	}

	pulseBlood( amount = 1, decayPerSec = 2.2 ) {

		const a = ( typeof amount === 'number' && Number.isFinite( amount ) ) ? amount : 1;
		const lvl = this._bloodLevel + a;
		this._bloodLevel = lvl < 0 ? 0 : ( lvl > 1 ? 1 : lvl );

		if ( typeof decayPerSec === 'number' && Number.isFinite( decayPerSec ) && decayPerSec > 0 ) {

			this._bloodDecay = decayPerSec;

		}

	}

	render( dt ) {

		if ( this._disposed || this._contextLost ) return;

		const renderer = this.renderer;
		const step = ( typeof dt === 'number' && Number.isFinite( dt ) && dt > 0 )
			? ( dt > 0.25 ? 0.25 : dt )
			: 0.0166667;

		this._time += step;
		if ( this._time > 3600 ) this._time -= 3600;

		if ( this._bloodLevel > 0 ) {

			const lvl = this._bloodLevel - this._bloodDecay * step;
			this._bloodLevel = lvl > 0 ? lvl : 0;

		}

		const db = renderer.getDrawingBufferSize( this._dbSize );

		if ( db.x !== this._syncW || db.y !== this._syncH ) {

			this._syncW = db.x;
			this._syncH = db.y;
			this._pixelRatio = typeof renderer.getPixelRatio === 'function' ? renderer.getPixelRatio() : 1;
			this._applyDeviceSize( db.x, db.y );

		}

		if ( ! this._active ) return;

		this._syncOutputDefines();
		this._syncUniforms();

		const prevTarget = renderer.getRenderTarget();
		const prevAutoClear = renderer.autoClear;

		try {

			// the scene target belongs to us: clear it even if the app runs with
			// autoClear off, or the HDR buffer accumulates frame over frame
			renderer.autoClear = true;
			renderer.setRenderTarget( this._rtScene );
			renderer.render( this.scene, this.camera );

			renderer.autoClear = false;

			const useBloom = this._blurPasses > 0 && this._rtBloomA !== null && this._rtBloomB !== null;

			if ( useBloom ) {

				this._quad.material = this._brightMat;
				this._brightUniforms.tDiffuse.value = this._rtScene.texture;
				renderer.setRenderTarget( this._rtBloomA );
				renderer.render( this._fsScene, this._fsCamera );

				this._quad.material = this._blurMat;
				const baseRadius = clampNum( this.params.bloomRadius, 0, 2, 0.9 );

				for ( let i = 0; i < this._blurPasses; i ++ ) {

					const rad = Math.max( 0.05, baseRadius ) * ( i === 0 ? 1 : 2.35 );

					// horizontal, deliberately wider than vertical: embers smear sideways
					this._blurUniforms.tDiffuse.value = this._rtBloomA.texture;
					this._blurUniforms.uStep.value.set( rad * 1.35 / this._bw, 0 );
					renderer.setRenderTarget( this._rtBloomB );
					renderer.render( this._fsScene, this._fsCamera );

					this._blurUniforms.tDiffuse.value = this._rtBloomB.texture;
					this._blurUniforms.uStep.value.set( 0, rad * 0.95 / this._bh );
					renderer.setRenderTarget( this._rtBloomA );
					renderer.render( this._fsScene, this._fsCamera );

				}

				this._compositeUniforms.tBloom.value = this._rtBloomA.texture;

			} else {

				this._compositeUniforms.tBloom.value = null;

			}

			this._quad.material = this._compositeMat;
			this._compositeUniforms.tDiffuse.value = this._rtScene.texture;
			renderer.setRenderTarget( null );
			renderer.render( this._fsScene, this._fsCamera );

		} finally {

			renderer.autoClear = prevAutoClear;
			renderer.setRenderTarget( prevTarget );

		}

	}

	dispose() {

		if ( this._disposed ) return;
		this._disposed = true;
		this._active = false;

		if ( this._canvas && typeof this._canvas.removeEventListener === 'function' ) {

			this._canvas.removeEventListener( 'webglcontextlost', this._onContextLost, false );
			this._canvas.removeEventListener( 'webglcontextrestored', this._onContextRestored, false );

		}

		this._canvas = null;

		if ( this._rtScene ) {

			this._rtScene.dispose();
			this._rtScene = null;

		}

		this._disposeBloomTargets();

		this._brightUniforms.tDiffuse.value = null;
		this._blurUniforms.tDiffuse.value = null;
		this._compositeUniforms.tDiffuse.value = null;
		this._compositeUniforms.tBloom.value = null;

		this._brightMat.dispose();
		this._blurMat.dispose();
		this._compositeMat.dispose();
		this._geometry.dispose();

		this._fsScene.remove( this._quad );
		this._quad.material = null;
		this._quad = null;
		this._fsScene = null;
		this._fsCamera = null;

	}

	// --------------------------------------------------------------- private

	_makeMaterial( fragmentShader, uniforms, defines ) {

		const mat = new THREE.RawShaderMaterial( {
			glslVersion: THREE.GLSL3,
			uniforms,
			vertexShader: VERT,
			fragmentShader,
			depthTest: false,
			depthWrite: false,
			transparent: false,
			side: THREE.DoubleSide,
			blending: THREE.NoBlending,
			toneMapped: false,
		} );

		if ( defines ) mat.defines = defines;
		return mat;

	}

	_makeTarget( w, h, depth, samples ) {

		const rt = new THREE.WebGLRenderTarget( w, h, {
			minFilter: THREE.LinearFilter,
			magFilter: THREE.LinearFilter,
			wrapS: THREE.ClampToEdgeWrapping,
			wrapT: THREE.ClampToEdgeWrapping,
			format: THREE.RGBAFormat,
			type: THREE.HalfFloatType,
			colorSpace: THREE.NoColorSpace,
			depthBuffer: depth === true,
			stencilBuffer: false,
			samples: samples || 0,
		} );

		rt.texture.generateMipmaps = false;
		return rt;

	}

	_ensureBloomTargets() {

		const w = this._bw > 0 ? this._bw : 1;
		const h = this._bh > 0 ? this._bh : 1;

		if ( this._rtBloomA === null ) this._rtBloomA = this._makeTarget( w, h, false, 0 );
		else this._rtBloomA.setSize( w, h );

		if ( this._rtBloomB === null ) this._rtBloomB = this._makeTarget( w, h, false, 0 );
		else this._rtBloomB.setSize( w, h );

	}

	_disposeBloomTargets() {

		if ( this._rtBloomA ) {

			this._rtBloomA.dispose();
			this._rtBloomA = null;

		}

		if ( this._rtBloomB ) {

			this._rtBloomB.dispose();
			this._rtBloomB = null;

		}

		this._compositeUniforms.tBloom.value = null;

	}

	_applyQuality( q ) {

		this.quality = q;
		this._blurPasses = q === 'high' ? 2 : ( q === 'medium' ? 1 : 0 );

		const wantBloom = this._blurPasses > 0;

		if ( wantBloom ) this._ensureBloomTargets();
		else this._disposeBloomTargets();

		const flag = wantBloom ? 1 : 0;

		if ( this._compositeMat.defines.BLOOM !== flag ) {

			this._compositeMat.defines.BLOOM = flag;
			this._compositeMat.needsUpdate = true;

		}

		const samples = q === 'high' ? 4 : 0;

		if ( this._rtScene && this._rtScene.samples !== samples ) {

			this._rtScene.samples = samples;
			this._rtScene.dispose();

		}

		// grain stays roughly 1 CSS pixel wide regardless of the sample count
		this._updateGrainPixel();

	}

	_updateGrainPixel() {

		const pr = ( typeof this._pixelRatio === 'number' && this._pixelRatio > 0 )
			? this._pixelRatio
			: ( typeof this.renderer.getPixelRatio === 'function' ? this.renderer.getPixelRatio() : 1 );

		const px = Math.max( 1, Math.round( pr * 0.85 ) );
		this._compositeUniforms.uGrainPixel.value = px;

	}

	_applyDeviceSize( dw, dh ) {

		const caps = this.renderer.capabilities;
		const maxSize = caps && caps.maxTextureSize > 0 ? caps.maxTextureSize : 4096;

		let w = Math.round( dw );
		let h = Math.round( dh );

		if ( ! Number.isFinite( w ) || ! Number.isFinite( h ) ) {

			w = 0;
			h = 0;

		}

		if ( w > maxSize ) w = maxSize;
		if ( h > maxSize ) h = maxSize;

		if ( w < 1 || h < 1 ) {

			// zero-size canvas (hidden tab, display:none): stand down entirely
			this._active = false;
			this._w = 0;
			this._h = 0;
			return;

		}

		this._active = true;

		if ( w === this._w && h === this._h ) {

			this._updateGrainPixel();
			return;

		}

		this._w = w;
		this._h = h;
		// Half resolution. Quarter res is cheaper, but on a field of tiny bright
		// embers the upsample shows as a visible grid of blocks — the blur has
		// nothing to smooth between the points.
		this._bw = Math.max( 1, w >> 1 );
		this._bh = Math.max( 1, h >> 1 );

		if ( this._rtScene ) this._rtScene.setSize( w, h );
		if ( this._rtBloomA && this._rtBloomB ) this._ensureBloomTargets();

		this._brightUniforms.uTexel.value.set( 1 / w, 1 / h );
		this._compositeUniforms.uTexel.value.set( 1 / w, 1 / h );
		this._updateGrainPixel();

	}

	_syncOutputDefines() {

		const renderer = this.renderer;
		const defines = this._compositeMat.defines;

		const tm = renderer.toneMapping | 0;
		const cs = renderer.outputColorSpace;
		const srgb = ( cs === THREE.LinearSRGBColorSpace || cs === THREE.NoColorSpace ) ? 0 : 1;

		if ( defines.TONEMAP !== tm || defines.SRGB_OUT !== srgb ) {

			defines.TONEMAP = tm;
			defines.SRGB_OUT = srgb;
			this._compositeMat.needsUpdate = true;

		}

	}

	_syncUniforms() {

		const p = this.params;
		const b = this._brightUniforms;
		const c = this._compositeUniforms;
		const renderer = this.renderer;

		b.uThreshold.value = clampNum( p.bloomThreshold, 0, 2, 0.62 );

		const exposure = ( typeof renderer.toneMappingExposure === 'number' && Number.isFinite( renderer.toneMappingExposure ) )
			? renderer.toneMappingExposure
			: 1;

		const blood = clampNum( p.bloodTint, 0, 1, 0 ) + this._bloodLevel;

		c.uTime.value = this._time;
		c.uExposure.value = exposure;
		c.uBloomStrength.value = clampNum( p.bloomStrength, 0, 2, 0.85 );
		c.uVignette.value = clampNum( p.vignette, 0, 1.5, 0.85 );
		c.uGrain.value = clampNum( p.grain, 0, 1, 0.32 );
		c.uAberration.value = clampNum( p.aberration, 0, 3, 0.9 );
		c.uBlood.value = blood > 1 ? 1 : blood;
		c.uDesaturate.value = clampNum( p.desaturate, 0, 1, 0.35 );
		c.uContrast.value = clampNum( p.contrast, 0.5, 2, 1.12 );
		c.uLift.value = clampNum( p.lift, - 0.2, 0.2, - 0.02 );
		c.uFog.value = clampNum( p.fogPulse, 0, 1, 0 );

	}

}

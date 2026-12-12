import { useCallback, useEffect, useId, useRef, useState, type RefObject } from 'react';
import { animate, useReducedMotionConfig } from 'framer-motion';
import roppoBodyUrl from '../assets/roppo/roppo-body.webp';
import { BlobMascot, roppoSkinFor, type BotActivityState, type MascotVariant } from './BlobMascot';
import { requestMinimumSpinMs, requestMorphMs, requestSpinMs } from '../data/roppo-request';
import {
  flowBetween, fluidCutouts, fluidEyes, fluidOutline, nativeEyeOpacity, roppoRequestPose, roppoRestPose,
  type FluidPose,
} from './roppo-fluid-geometry';
import './roppo-morph.css';

const spinAccelerationMs = 180;
const spinAccelerationAngle = 180 * spinAccelerationMs / requestSpinMs;
const spinStartAperture = 0.95;
const rotationAt = (angle: number) => ({ transform: 'rotate(' + angle + 'deg)' });

function RequestRing({ size, variant, native, requesting, onRest, onSpin }: {
  size: number;
  variant: MascotVariant;
  native: RefObject<HTMLSpanElement>;
  requesting: boolean;
  onRest: () => void;
  onSpin: () => void;
}) {
  const id = useId();
  const outlineId = id + '-outline';
  const maskId = id + '-openings';
  const textureId = id + '-texture';
  const bevelId = id + '-bevel';
  const mask = 'url(#' + maskId + ')';
  const reducedMotion = useReducedMotionConfig();
  const current = useRef(roppoRestPose);
  const outline = useRef<SVGPathElement>(null);
  const cutouts = useRef<SVGPathElement>(null);
  const maskedSurface = useRef<SVGGElement>(null);
  const texture = useRef<SVGUseElement>(null);
  const eyes = useRef<SVGGElement>(null);
  const rotor = useRef<HTMLSpanElement>(null);
  const rotation = useRef(0);

  useEffect(() => {
    const target = requesting ? roppoRequestPose : roppoRestPose;
    const group = rotor.current;
    const sprite = native.current;
    if (!group || !sprite) return;

    const paint = (pose: FluidPose) => {
      current.current = pose;
      outline.current?.setAttribute('d', fluidOutline(pose));
      const openings = fluidCutouts(pose);
      cutouts.current?.setAttribute('d', openings);
      if (openings) {
        if (!maskedSurface.current?.hasAttribute('mask')) maskedSurface.current?.setAttribute('mask', mask);
      } else {
        maskedSurface.current?.removeAttribute('mask');
      }
      texture.current?.setAttribute('opacity', String(1 - pose.aperture));
      eyes.current?.setAttribute('transform', fluidEyes(pose));
      eyes.current?.setAttribute('opacity', String(pose.eyeOpacity));
      const blending = pose.surfaceMix > 0 && pose.surfaceMix < 1;
      group.style.opacity = String(pose.surfaceMix);
      group.style.mixBlendMode = blending ? 'plus-lighter' : '';
      sprite.style.opacity = pose.surfaceMix ? String(1 - pose.surfaceMix) : '';
      if (blending) {
        sprite.style.setProperty('--roppo-eye-handoff', String(nativeEyeOpacity(pose)));
      } else {
        sprite.style.removeProperty('--roppo-eye-handoff');
      }
      sprite.style.transform = blending
        ? `skewX(${-10 * pose.sway}deg) scale(${1 - 0.84 * pose.squeeze}, ${1 + pose.squeeze})`
        : '';
    };

    if (reducedMotion) {
      paint(target);
      if (!requesting) onRest();
      return;
    }

    const turns: Animation[] = [];
    const start = rotation.current;
    const flow = flowBetween(current.current, target);
    if (!requesting && start) {
      turns.push(group.animate([rotationAt(start), rotationAt(0)], {
        duration: requestMorphMs, easing: 'cubic-bezier(.24,.74,.28,1)', fill: 'forwards',
      }));
    }
    const progress = requesting ? [0, 0.24, 0.24, 0.89, 1] : [0, 0.33, 0.76, 1];
    const animation = animate(0, progress, {
      duration: requestMorphMs / 1_000,
      times: requesting ? [0, 0.24, 0.36, 0.76, 1] : [0, 0.31, 0.65, 1],
      ease: requesting ? [[0.34, 0.04, 0.44, 1], 'linear', [0.23, 0.04, 0.25, 1], [0.21, 0.65, 0.31, 1]]
        : [[0.25, 0.1, 0.34, 1], [0.28, 0.04, 0.28, 1], [0.21, 0.68, 0.31, 1]],
      onUpdate: value => {
        const pose = flow(value);
        paint(pose);
        if (requesting && pose.aperture >= spinStartAperture && !turns.length) {
          const accelerated = start + spinAccelerationAngle;
          turns.push(group.animate([rotationAt(start), rotationAt(accelerated)], {
            duration: spinAccelerationMs, easing: 'cubic-bezier(.333,0,.667,.333)', fill: 'forwards',
          }));
          turns.push(group.animate([rotationAt(accelerated), rotationAt(accelerated + 360)], {
            delay: spinAccelerationMs, duration: requestSpinMs, iterations: Infinity,
          }));
          group.dataset.spinning = 'true';
          onSpin();
        }
      },
      onComplete: () => {
        paint(target);
        if (!requesting) onRest();
      },
    });

    return () => {
      animation.stop();
      if (turns.length) {
        const transform = getComputedStyle(group).transform;
        const matrix = new DOMMatrixReadOnly(transform === 'none' ? undefined : transform);
        const angle = Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
        // Only a settled ring can change by 120 degrees without a visible jump.
        rotation.current = current.current === roppoRequestPose ? angle - 120 * Math.ceil(angle / 120) : angle;
        group.style.transform = rotationAt(rotation.current).transform;
        for (const turn of turns) turn.cancel();
      }
      delete group.dataset.spinning;
    };
  }, [mask, native, onRest, onSpin, reducedMotion, requesting]);

  return (
    <span ref={rotor} className="roppo-morph__rotor" aria-hidden="true">
      <svg className="roppo-morph" width={size} height={size} viewBox="-4 -4 108 108" data-skin={roppoSkinFor(variant)}>
        <defs>
          <path id={outlineId} ref={outline} className="roppo-morph__outline" d={restingOutline} />
          <pattern id={textureId} x={-4} y={-4} width={108} height={108} patternUnits="userSpaceOnUse"
            viewBox="27 27 41 32" preserveAspectRatio="none">
            <image href={roppoBodyUrl} width={100} height={100} />
          </pattern>
          <filter id={bevelId} filterUnits="userSpaceOnUse" x={-4} y={-4} width={108} height={108}
            colorInterpolationFilters="sRGB">
            <feGaussianBlur in="SourceAlpha" stdDeviation={2.4} result="softEdge" />
            <feComposite in="SourceAlpha" in2="softEdge" operator="out" result="rim" />
            <feFlood floodColor="#78797c" floodOpacity={0.55} />
            <feComposite in2="rim" operator="in" result="rimLight" />
            <feMerge>
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="rimLight" />
            </feMerge>
          </filter>
          <mask id={maskId} x={-4} y={-4} width={108} height={108} maskUnits="userSpaceOnUse" style={{ maskType: 'luminance' }}>
            <rect x={-4} y={-4} width={108} height={108} fill="white" />
            <path ref={cutouts} fill="black" />
          </mask>
        </defs>
        <g className="roppo-morph__surface">
          <g filter={'url(#' + bevelId + ')'}>
            <g ref={maskedSurface}>
              <use href={'#' + outlineId} fill="#252527" />
              <use ref={texture} href={'#' + outlineId} fill={'url(#' + textureId + ')'} />
            </g>
          </g>
        </g>
        <g ref={eyes} transform={restingEyes} fill="#f6f2e1" opacity={0}>
          <rect x={-10} y={-5.95} width={6.6} height={11.9} rx={3.3} />
          <rect x={3.4} y={-5.95} width={6.6} height={11.9} rx={3.3} />
        </g>
      </svg>
    </span>
  );
}

const restingOutline = fluidOutline(roppoRestPose);
const restingEyes = fluidEyes(roppoRestPose);

export function RoppoRequestAvatar({ variant, size, state, requesting }: {
  variant: MascotVariant;
  size: number;
  state?: BotActivityState;
  requesting: boolean;
}) {
  const [transitioning, keepTransition] = useState(requesting);
  const [minimumSpin, setMinimumSpin] = useState(false);
  const spinTimer = useRef<number>();
  const native = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (requesting) keepTransition(true); }, [requesting]);
  useEffect(() => () => window.clearTimeout(spinTimer.current), []);
  const startSpin = useCallback(() => {
    window.clearTimeout(spinTimer.current);
    setMinimumSpin(true);
    spinTimer.current = window.setTimeout(() => setMinimumSpin(false), requestMinimumSpinMs);
  }, []);
  const finish = useCallback(() => keepTransition(false), []);
  const holding = requesting || minimumSpin;
  const visible = holding || transitioning;

  return (
    <span className="roppo-request-avatar" data-requesting={holding} data-morphing={visible}>
      <span ref={native} className="roppo-request-avatar__native">
        <BlobMascot
          variant={variant}
          size={size}
          state={state}
          interactive={!holding}
          animated={!holding}
          suppressIdleGlance={visible}
        />
      </span>
      {visible && <RequestRing size={size} variant={variant} native={native} requesting={holding} onRest={finish} onSpin={startSpin} />}
    </span>
  );
}

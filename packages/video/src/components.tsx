import React from 'react';
import {interpolate, spring, useCurrentFrame, useVideoConfig, AbsoluteFill} from 'remotion';

export const COLORS = {
  ink: '#16213A',
  inkDark: '#101827',
  amber: '#FFB648',
  mint: '#7FE3C6',
  paper: '#F5F3EC',
  slate: '#8A93A6',
};

// Fades a scene in over the first ~15 frames and out over the last ~15 frames
// relative to that scene's own local frame count (pass durationInFrames of the Sequence).
export const useSceneOpacity = (durationInFrames: number, edge = 15) => {
  const frame = useCurrentFrame();
  return interpolate(
    frame,
    [0, edge, durationInFrames - edge, durationInFrames],
    [0, 1, 1, 0],
    {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}
  );
};

export const SceneBackground: React.FC<{children: React.ReactNode}> = ({children}) => (
  <AbsoluteFill
    style={{
      background: `linear-gradient(135deg, ${COLORS.ink} 0%, ${COLORS.inkDark} 100%)`,
      fontFamily: 'Arial, Helvetica, sans-serif',
    }}
  >
    {children}
    <Watermark />
  </AbsoluteFill>
);

export const Watermark: React.FC = () => (
  <div
    style={{
      position: 'absolute',
      bottom: 40,
      right: 56,
      fontFamily: 'monospace',
      fontSize: 20,
      letterSpacing: 4,
      color: COLORS.mint,
      opacity: 0.55,
    }}
  >
    STRUCTURED64
  </div>
);

export const SpringText: React.FC<{
  children: React.ReactNode;
  delay?: number;
  fontSize?: number;
  color?: string;
  weight?: number | string;
  style?: React.CSSProperties;
}> = ({children, delay = 0, fontSize = 64, color = COLORS.paper, weight = 700, style}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const localFrame = Math.max(0, frame - delay);
  const progress = spring({fps, frame: localFrame, config: {damping: 14, mass: 0.6}});
  const translateY = interpolate(progress, [0, 1], [30, 0]);

  return (
    <div
      style={{
        fontSize,
        fontWeight: weight as any,
        color,
        opacity: progress,
        transform: `translateY(${translateY}px)`,
        lineHeight: 1.15,
        ...style,
      }}
    >
      {children}
    </div>
  );
};

export const StatBadge: React.FC<{label: string; value: string; delay?: number}> = ({
  label,
  value,
  delay = 0,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const progress = spring({fps, frame: Math.max(0, frame - delay), config: {damping: 16}});

  return (
    <div
      style={{
        opacity: progress,
        transform: `scale(${interpolate(progress, [0, 1], [0.85, 1])})`,
        background: 'rgba(255,255,255,0.06)',
        border: `1px solid ${COLORS.slate}55`,
        borderRadius: 8,
        padding: '20px 32px',
        display: 'inline-block',
        marginRight: 20,
      }}
    >
      <div style={{fontFamily: 'monospace', fontSize: 16, color: COLORS.mint, letterSpacing: 1}}>
        {label}
      </div>
      <div style={{fontSize: 40, fontWeight: 700, color: COLORS.paper, marginTop: 6}}>{value}</div>
    </div>
  );
};

// Simple horizontal range bar for the revenue estimate scene
export const RangeBar: React.FC<{low: number; high: number; delay?: number}> = ({
  low,
  high,
  delay = 0,
}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  const progress = spring({fps, frame: Math.max(0, frame - delay), config: {damping: 18}});
  const widthPct = interpolate(progress, [0, 1], [0, 70]);

  return (
    <div style={{width: 760, marginTop: 30}}>
      <div
        style={{
          height: 14,
          borderRadius: 7,
          background: 'rgba(255,255,255,0.08)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            height: '100%',
            width: `${widthPct}%`,
            marginLeft: '15%',
            background: `linear-gradient(90deg, ${COLORS.amber}, ${COLORS.mint})`,
            borderRadius: 7,
          }}
        />
      </div>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          marginTop: 14,
          fontFamily: 'monospace',
          fontSize: 20,
          color: COLORS.slate,
        }}
      >
        <span>$0</span>
        <span style={{color: COLORS.paper, fontSize: 28, fontWeight: 700}}>
          ${low.toLocaleString()}–${high.toLocaleString()}/mo
        </span>
        <span>$5,000+</span>
      </div>
    </div>
  );
};

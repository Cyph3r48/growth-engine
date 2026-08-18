import React from 'react';
import {AbsoluteFill, Audio, Sequence, staticFile, useVideoConfig} from 'remotion';
import {SCENE_ORDER, type AuditVideoProps, type SceneKey} from './types';
import {fallbackSceneFrames, HEAD_PAD_FRAMES} from './timing';
import {COLORS, RangeBar, SceneBackground, SpringText, StatBadge, useSceneOpacity} from './components';

/**
 * Scene lengths arrive as the `sceneFrames` prop, computed by calculateMetadata
 * in Root.tsx from the actual narration audio. Nothing here is hardcoded to a
 * clock time — the visuals follow the voice.
 */

type SceneShellProps = {
  durationInFrames: number;
  audioSrc?: string;
  children: React.ReactNode;
};

const SceneShell: React.FC<SceneShellProps> = ({durationInFrames, audioSrc, children}) => {
  const {fps} = useVideoConfig();
  const opacity = useSceneOpacity(durationInFrames);

  return (
    <SceneBackground>
      {audioSrc ? (
        <Sequence from={HEAD_PAD_FRAMES(fps)}>
          <Audio src={staticFile(audioSrc)} />
        </Sequence>
      ) : null}
      <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', opacity}}>
        {children}
      </AbsoluteFill>
    </SceneBackground>
  );
};

const Scene1Hook: React.FC<{businessName: string; ownerName?: string | null}> = ({
  businessName,
  ownerName,
}) => (
  <div style={{textAlign: 'center'}}>
    <SpringText fontSize={28} color={COLORS.mint} weight={500} style={{letterSpacing: 6, marginBottom: 24}}>
      {ownerName ? `AN AUDIT FOR ${ownerName.toUpperCase()} AT` : 'AN AUDIT FOR'}
    </SpringText>
    <SpringText fontSize={80} delay={8} style={{maxWidth: 1100}}>
      {businessName}
    </SpringText>
  </div>
);

const Scene2Intro: React.FC<{vertical: string}> = ({vertical}) => (
  <div style={{textAlign: 'center', maxWidth: 1000}}>
    <SpringText fontSize={22} color={COLORS.amber} weight={600} style={{letterSpacing: 3, marginBottom: 20}}>
      FREE AUDIT · NO OBLIGATION
    </SpringText>
    <SpringText fontSize={44} delay={8} weight={400} color={COLORS.paper}>
      A quick look at how {vertical} businesses like yours handle inbound leads.
    </SpringText>
  </div>
);

const Scene3Finding: React.FC<{reviewCount: number; rating: number; findingText: string}> = ({
  reviewCount,
  rating,
  findingText,
}) => (
  <div style={{textAlign: 'center', maxWidth: 1100}}>
    <div style={{marginBottom: 40}}>
      <StatBadge label="REVIEWS" value={`${reviewCount}`} delay={0} />
      <StatBadge label="RATING" value={`${rating}★`} delay={8} />
    </div>
    <SpringText fontSize={38} delay={20} weight={400} style={{maxWidth: 950}}>
      Solid reputation — but {findingText}.
    </SpringText>
  </div>
);

const Scene4Gap: React.FC<{gapText: string}> = ({gapText}) => (
  <div style={{textAlign: 'center', maxWidth: 1050}}>
    <SpringText fontSize={26} color={COLORS.amber} weight={600} style={{letterSpacing: 3, marginBottom: 28}}>
      THE GAP
    </SpringText>
    <SpringText fontSize={46} delay={8} weight={500}>
      Right now, {gapText}.
    </SpringText>
    <SpringText fontSize={26} delay={24} color={COLORS.slate} weight={400} style={{marginTop: 26}}>
      Anyone calling after hours — or when the line's busy — goes to voicemail, or hangs up.
    </SpringText>
  </div>
);

const Scene5Revenue: React.FC<{revenueLow: number; revenueHigh: number; vertical: string}> = ({
  revenueLow,
  revenueHigh,
  vertical,
}) => (
  <div
    style={{
      textAlign: 'center',
      maxWidth: 1050,
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
    }}
  >
    <SpringText fontSize={26} color={COLORS.amber} weight={600} style={{letterSpacing: 3, marginBottom: 10}}>
      ESTIMATED MONTHLY IMPACT
    </SpringText>
    <RangeBar low={revenueLow} high={revenueHigh} delay={10} />
    <SpringText fontSize={22} delay={40} color={COLORS.slate} weight={400} style={{marginTop: 30, maxWidth: 800}}>
      Based on typical call volume for a {vertical} business your size. An estimate, not a guarantee — but a real
      range worth knowing.
    </SpringText>
  </div>
);

const Scene6Close: React.FC<{ctaText: string; businessName: string}> = ({ctaText, businessName}) => (
  <div style={{textAlign: 'center', maxWidth: 950}}>
    <SpringText fontSize={54} weight={600}>
      {ctaText}
    </SpringText>
    <SpringText fontSize={24} delay={14} color={COLORS.slate} weight={400} style={{marginTop: 22}}>
      Happy to show you exactly how this would work for {businessName} — no pressure either way.
    </SpringText>
  </div>
);

export const AuditVideo: React.FC<AuditVideoProps> = (props) => {
  const {
    businessName,
    vertical,
    reviewCount,
    rating,
    findingText,
    gapText,
    revenueLow,
    revenueHigh,
    ctaText,
    ownerName,
    voiceover,
    sceneFrames,
  } = props;

  const {fps} = useVideoConfig();
  const frames = sceneFrames ?? fallbackSceneFrames(fps);

  const sceneBody: Record<SceneKey, React.ReactNode> = {
    hook: <Scene1Hook businessName={businessName} ownerName={ownerName} />,
    intro: <Scene2Intro vertical={vertical} />,
    finding: <Scene3Finding reviewCount={reviewCount} rating={rating} findingText={findingText} />,
    gap: <Scene4Gap gapText={gapText} />,
    revenue: <Scene5Revenue revenueLow={revenueLow} revenueHigh={revenueHigh} vertical={vertical} />,
    close: <Scene6Close ctaText={ctaText} businessName={businessName} />,
  };

  let cursor = 0;

  return (
    <AbsoluteFill>
      {SCENE_ORDER.map((scene) => {
        const from = cursor;
        const durationInFrames = frames[scene];
        cursor += durationInFrames;

        return (
          <Sequence key={scene} from={from} durationInFrames={durationInFrames} name={scene}>
            <SceneShell durationInFrames={durationInFrames} audioSrc={voiceover?.[scene]}>
              {sceneBody[scene]}
            </SceneShell>
          </Sequence>
        );
      })}
    </AbsoluteFill>
  );
};

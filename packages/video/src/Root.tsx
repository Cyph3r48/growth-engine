import React from 'react';
import {Composition, type CalculateMetadataFunction} from 'remotion';
import {AuditVideo} from './AuditVideo';
import {defaultAuditVideoProps, type AuditVideoProps} from './types';
import {fallbackSceneFrames, resolveSceneFrames, totalFrames} from './timing';

export const FPS = 30;

/**
 * Runs before every render (and on every prop change in Studio).
 * Measures the six narration files, derives scene lengths, and sets the
 * composition's total duration to match. This is why the video is never
 * out of sync regardless of how long a given business's script runs.
 */
export const calculateAuditMetadata: CalculateMetadataFunction<AuditVideoProps> = async ({props}) => {
  const sceneFrames = await resolveSceneFrames(props.voiceover, FPS);

  return {
    durationInFrames: totalFrames(sceneFrames),
    fps: FPS,
    props: {...props, sceneFrames},
  };
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="AuditVideo"
      component={AuditVideo}
      // Placeholder only — calculateMetadata overrides this on every render.
      durationInFrames={totalFrames(fallbackSceneFrames(FPS))}
      fps={FPS}
      width={1920}
      height={1080}
      defaultProps={defaultAuditVideoProps}
      calculateMetadata={calculateAuditMetadata}
    />
  );
};

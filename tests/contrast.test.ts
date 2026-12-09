import { describe, expect, it } from 'vitest';

function relativeLuminance(hex: string): number {
  const channels = hex
    .slice(1)
    .match(/../g)!
    .map((channel) => parseInt(channel, 16) / 255)
    .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground: string, background: string): number {
  const foregroundLuminance = relativeLuminance(foreground);
  const backgroundLuminance = relativeLuminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}

const textPairs = [
  ['light body text', '#1F1F1F', '#FFFFFF'],
  ['light muted text', '#5F6368', '#FFFFFF'],
  ['light action button', '#FFFFFF', '#1A73E8'],
  ['light accent heading', '#006B78', '#FFFFFF'],
  ['light low badge', '#188038', '#EFFAF5'],
  ['light medium badge', '#1558B0', '#EDF7FA'],
  ['light high badge', '#8A4B00', '#FEF7EC'],
  ['light danger badge', '#B3261E', '#FDF1F1'],
  ['dark body text', '#E8EAED', '#1B1C1F'],
  ['dark muted text', '#9AA0A6', '#1B1C1F'],
  ['dark action button', '#0B0B0F', '#8AB4F8'],
  ['dark accent heading', '#8AB4F8', '#1B1C1F'],
  ['dark low badge', '#81C995', '#1B1C1F'],
  ['dark medium badge', '#8AB4F8', '#1B1C1F'],
  ['dark high badge', '#FDD663', '#1B1C1F'],
  ['dark danger badge', '#F28B82', '#1B1C1F'],
] as const;

describe('Clear color contrast tokens', () => {
  it.each(textPairs)('%s meets WCAG AA text contrast', (_name, foreground, background) => {
    expect(contrastRatio(foreground, background)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps focus indicators at or above 3:1 against each theme surface', () => {
    expect(contrastRatio('#4285F4', '#FFFFFF')).toBeGreaterThanOrEqual(3);
    expect(contrastRatio('#8AB4F8', '#1B1C1F')).toBeGreaterThanOrEqual(3);
  });
});

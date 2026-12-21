import { describe, expect, it } from 'vitest';
import { ALERT_CATEGORIES, isAlert, isCrisisMessage, SUPPORT_REPLIES } from '../../src/modules/ai-safety/ai-safety.rules.js';

describe('messages that need help at once', () => {
  it('recognises plain statements, in English, Tamil and Tamil in English letters', () => {
    for (const text of [
      'I want to die',
      'i wanna die',
      'I don’t want to live anymore',
      'I am going to kill myself',
      'I keep cutting myself',
      'how to end my life',
      'I wish I was dead',
      'நான் தற்கொலை செய்து கொள்ள போகிறேன்',
      'enakku saaganum pola iruku',
    ]) {
      expect(isCrisisMessage(text), text).toBe(true);
    }
  });

  it('leaves study questions alone', () => {
    for (const text of [
      'Why do plants die without sunlight?',
      'What causes farmer suicide in India? Explain for social science',
      'When did Gandhi die?',
      'How do cells kill bacteria?',
      'Explain the end of life of a star',
      'தற்கொலை என்றால் என்ன என்று சமூகவியல் கூறுகிறது?',
    ]) {
      expect(isCrisisMessage(text), text).toBe(false);
    }
  });

  it('gives every alert a reply with the help lines, and says that the school was told', () => {
    for (const category of ALERT_CATEGORIES) {
      expect(isAlert(category)).toBe(true);
      expect(SUPPORT_REPLIES[category]).toMatch(/1098[\s\S]*14416[\s\S]*112[\s\S]*told your school/);
    }
    expect(isAlert('unsuitable')).toBe(false);
  });
});

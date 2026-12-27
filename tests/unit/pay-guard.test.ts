import { describe, expect, it } from 'vitest';
import { looksLikePayAction } from '../../src/core/pay-guard';

describe('looksLikePayAction (continue must never be pay)', () => {
  it.each([
    'Autorizovať platbu',
    'AUTHORISE PAYMENT',
    'Objednať a zaplatiť',
    'Zaplatiť 29,95 €',
    'Dokončiť nákup',
    'Place order',
    'Buy now',
    'Kúpiť',
  ])('%j looks like paying', (label) => expect(looksLikePayAction(label)).toBe(true));

  it.each(['Pokračovať', 'Continue', 'Pokračovať k platbe', 'Continue to payment', 'Uložiť', ''])(
    '%j does not',
    (label) => expect(looksLikePayAction(label)).toBe(false),
  );

  it('shop-specific phrases are added', () => {
    expect(looksLikePayAction('Finalizar', ['finalizar'])).toBe(true);
  });
});

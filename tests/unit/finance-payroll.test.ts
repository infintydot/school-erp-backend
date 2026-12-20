import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifyWebhookSignature } from '../../src/modules/finance/finance.service.js';
import { calculatePayrollDeductions } from '../../src/modules/operations/operations.service.js';

describe('Phase 7 unit logic: Webhook HMAC & Payroll Math', () => {
  it('verifies HMAC-SHA256 payment webhook signatures safely', () => {
    const secret = 'super-secret-webhook-key-12345';
    const rawBody = JSON.stringify({
      gatewayOrderId: 'ord_abc123',
      gatewayPaymentId: 'pay_xyz789',
      amountMinorUnits: 500000,
      status: 'captured',
    });
    const validSig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyWebhookSignature(rawBody, validSig, secret)).toBe(true);
    expect(verifyWebhookSignature(rawBody + ' ', validSig, secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, 'invalid-signature', secret)).toBe(false);
    expect(verifyWebhookSignature(rawBody, undefined, secret)).toBe(false);
  });

  it('calculates LOP, PF, and Net Salary accurately in minor units', () => {
    // ₹52,000 gross (5,200,000 paise), 26 working days, 2 LOP days => ₹4,000 LOP
    // 12% PF => ₹6,240 PF; ₹500 other => Net = ₹41,260 (4,126,000 paise)
    const result = calculatePayrollDeductions({
      workingDays: 26,
      lopDays: 2,
      grossMinorUnits: 5_200_000,
      pfPercentage: 12,
      esiPercentage: 0,
      taxMinorUnits: 0,
      otherDeductionsMinorUnits: 50_000,
    });

    expect(result).toEqual({
      lopDeductionMinorUnits: 400_000,
      pfDeductionMinorUnits: 624_000,
      otherDeductionsMinorUnits: 50_000,
      netMinorUnits: 4_126_000,
    });

    expect(() =>
      calculatePayrollDeductions({
        workingDays: 26,
        lopDays: 27,
        grossMinorUnits: 5_000_000,
        pfPercentage: 12,
        esiPercentage: 0,
        taxMinorUnits: 0,
        otherDeductionsMinorUnits: 0,
      }),
    ).toThrow(/lopDays/i);
  });
});

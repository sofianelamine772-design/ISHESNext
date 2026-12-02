import { enforceInstallmentStop } from '@/lib/stripe-subscription-stop';

function client(opts: { total?: string; status?: string; paid: number; open?: string[] }) {
  return {
    subscriptions: {
      retrieve: jest.fn().mockResolvedValue({
        status: opts.status || 'active',
        metadata: opts.total ? { installments_total: opts.total } : {},
        current_period_start: 1_000_000,
        current_period_end: 1_000_000 + 30 * 86400,
        cancel_at: null,
      }),
      cancel: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
    },
    invoices: {
      list: jest.fn(async (p: any) =>
        p.status === 'paid'
          ? { data: Array.from({ length: opts.paid }, (_, i) => ({ id: `in_p${i}`, amount_paid: 26600 })) }
          : { data: (opts.open || []).map((id) => ({ id })) },
      ),
      voidInvoice: jest.fn().mockResolvedValue({}),
    },
  };
}

describe('enforceInstallmentStop', () => {
  it('cas Kubiak : 3/3 payées + 4e facture refusée → abonnement annulé et 4e facture annulée', async () => {
    const c = client({ total: '3', status: 'past_due', paid: 3, open: ['in_4e'] });
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res).toMatchObject({ action: 'cancelled', total: 3, paidCount: 3, voidedInvoiceIds: ['in_4e'] });
    expect(c.subscriptions.cancel).toHaveBeenCalledWith('sub_1');
    expect(c.invoices.voidInvoice).toHaveBeenCalledWith('in_4e');
  });

  it('2/3 payées : ne coupe rien, pose seulement la date de fin', async () => {
    const c = client({ total: '3', paid: 2 });
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res.action).toBe('cancel_at_set');
    expect(c.subscriptions.cancel).not.toHaveBeenCalled();
    expect(c.invoices.voidInvoice).not.toHaveBeenCalled();
  });

  it('abonnement sans nombre de mensualités (ancien / manuel) : ne touche à rien', async () => {
    const c = client({ paid: 9, open: ['in_x'] });
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res.action).toBe('none');
    expect(c.subscriptions.cancel).not.toHaveBeenCalled();
    expect(c.invoices.voidInvoice).not.toHaveBeenCalled();
  });

  it('factures à 0 € (pack offert, crédit) ne comptent pas comme mensualité payée', async () => {
    const c = client({ total: '3', paid: 0 });
    (c.invoices.list as jest.Mock).mockImplementation(async (p: any) =>
      p.status === 'paid'
        ? { data: [{ id: 'a', amount_paid: 26600 }, { id: 'b', amount_paid: 26600 }, { id: 'c', amount_paid: 0 }] }
        : { data: [] },
    );
    const res = await enforceInstallmentStop(c, 'sub_1');
    expect(res.paidCount).toBe(2);
    expect(c.subscriptions.cancel).not.toHaveBeenCalled();
  });
});

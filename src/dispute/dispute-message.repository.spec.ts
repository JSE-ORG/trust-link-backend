import { DisputeMessageRepository } from './dispute-message.repository';
import { DisputeRepository } from './dispute.repository';
import { EscrowRepository } from '../escrow/escrow.repository';
import { PrismaService } from '../prisma/prisma.service';

describe('DisputeMessageRepository (#1395)', () => {
  let prisma: PrismaService;
  let messages: DisputeMessageRepository;
  let disputeId: string;

  beforeEach(async () => {
    prisma = new PrismaService();
    await prisma.reset();
    await prisma.vendorProfile.createMany({
      data: [{ address: 'vendor', businessName: 'Test Vendor' }],
      skipDuplicates: true,
    });
    const escrow = await new EscrowRepository(prisma).create(
      {
        itemName: 'Widget',
        itemRef: 'MSG-1',
        amount: 100,
        currency: 'USDC',
        buyerAddress: 'buyer',
      },
      'vendor',
    );
    const dispute = await new DisputeRepository(prisma).create({
      escrowId: escrow.id,
      reason: 'DAMAGED_ITEM',
    });
    disputeId = dispute.id;
    messages = new DisputeMessageRepository(prisma);
  });

  afterEach(async () => {
    await prisma?.$disconnect();
  });

  it('stores a message with its author role', async () => {
    const message = await messages.create({
      disputeId,
      authorAddress: 'buyer',
      authorRole: 'BUYER',
      body: 'Photos attached.',
    });

    expect(message).toMatchObject({
      disputeId,
      authorAddress: 'buyer',
      authorRole: 'BUYER',
      body: 'Photos attached.',
    });
    expect(message.createdAt).toBeInstanceOf(Date);
  });

  it('returns the thread oldest first and honours the cap', async () => {
    for (const [role, body] of [
      ['BUYER', 'one'],
      ['VENDOR', 'two'],
      ['ADMIN', 'three'],
    ] as const) {
      await messages.create({
        disputeId,
        authorAddress: role.toLowerCase(),
        authorRole: role,
        body,
      });
    }

    const all = await messages.findByDispute(disputeId, 10);
    expect(all.map((m) => m.body)).toEqual(['one', 'two', 'three']);
    expect(await messages.findByDispute(disputeId, 2)).toHaveLength(2);
    expect(await messages.findByDispute('other-dispute', 10)).toEqual([]);
  });
});

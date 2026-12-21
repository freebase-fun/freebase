// Small original fixtures. Each tuple defines a different handoff.
export const catalog = [
  [
    'rides',
    'Ride dispatch',
    'Rider',
    'Driver',
    'Pickup',
    'Union Station → Airport',
    'Requested',
    'Accepted',
  ],
  [
    'orders',
    'Northwind · orders',
    'Buyer',
    'Shipper',
    'Order',
    '12 cases of tea',
    'Placed',
    'Shipped',
  ],
  [
    'tracks',
    'Chinook · music',
    'Artist',
    'Curator',
    'Track',
    'Night train',
    'Submitted',
    'Featured',
  ],
  [
    'rentals',
    'Sakila · rentals',
    'Viewer',
    'Clerk',
    'Film',
    'Paper moon',
    'Reserved',
    'Collected',
  ],
  [
    'repairs',
    'AdventureWorks · bikes',
    'Customer',
    'Mechanic',
    'Repair',
    'Rear brake adjustment',
    'Booked',
    'Repaired',
  ],
  [
    'stock',
    'WideWorldImporters · stock',
    'Purchaser',
    'Receiver',
    'Shipment',
    'Chilled fruit · dock 4',
    'Expected',
    'Received',
  ],
  [
    'leave',
    'Employees · leave',
    'Employee',
    'Manager',
    'Request',
    'Friday afternoon',
    'Pending',
    'Approved',
  ],
].map(([table, title, owner, worker, field, sample, initial, final]) => ({
  table,
  title,
  owner,
  worker,
  field,
  sample,
  initial,
  final,
}));

export function recipe({ table, initial, final }, workerIds) {
  const eq = (value) => ({ _equals: value });
  const own = { owner_id: eq('$USER_ID') };
  const assigned = { worker_id: eq('$USER_ID') };
  const pending = { ...own, stage: eq(initial) };
  const user = (name) => ({
    name,
    type: 'uuid',
    nullable: false,
    references: { table: 'system_users' },
  });
  const columns = [
    user('owner_id'),
    user('worker_id'),
    { name: 'detail', type: 'text', nullable: false },
    { name: 'private_note', type: 'text', nullable: false },
    { name: 'stage', type: 'text', nullable: false, defaultValue: initial },
  ];
  return {
    schema: { name: table, columns },
    customers: [
      { table, action: 'read', columns: '*', rowFilter: own },
      {
        table,
        action: 'create',
        columns: ['owner_id', 'worker_id', 'detail', 'private_note'],
        checkFilter: { ...pending, worker_id: { _in: workerIds } },
      },
      {
        table,
        action: 'update',
        columns: ['detail'],
        rowFilter: pending,
        checkFilter: pending,
      },
      { table, action: 'delete', columns: '*', rowFilter: pending },
    ],
    staff: [
      { table, action: 'read', columns: ['id', 'detail', 'stage'], rowFilter: assigned },
      {
        table,
        action: 'update',
        columns: ['stage'],
        rowFilter: { ...assigned, stage: eq(initial) },
        checkFilter: { ...assigned, stage: eq(final) },
      },
    ],
  };
}

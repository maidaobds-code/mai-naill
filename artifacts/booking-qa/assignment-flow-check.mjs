import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
process.env.BOOKING_ASSIGN_SECRET = 'test-assignment-secret';
process.env.RESEND_API_KEY = 'test-resend-key';
process.env.RESEND_FROM = 'Mai Beauty Salon <booking@example.com>';
process.env.NEXT_PUBLIC_SITE_URL = 'https://salon.example.com';

let bookings = [];
const accounts = [
  { id: 'owner', role: 'owner', name: 'Owner', email: 'owner@example.com' },
  { id: 'manager', role: 'manager', name: 'Manager', email: 'manager@example.com' },
];
const staff = [{ id: 'staff-1', name: 'Mai', role: 'Nailist', email: 'mai@example.com', color: '#a93670' }];
const emails = [];

globalThis.fetch = async (url, options = {}) => {
  const value = String(url);
  if (value === 'https://api.resend.com/emails') {
    emails.push(JSON.parse(options.body));
    return new Response(JSON.stringify({ id: `email-${emails.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (value.startsWith('https://supabase.test/rest/v1/app_kv')) {
    if ((options.method || 'GET') === 'POST') {
      const row = JSON.parse(options.body)[0];
      if (row.key === 'nail-japan-bookings') bookings = row.value;
      return new Response(JSON.stringify([row]), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (value.includes('key=eq.nail-japan-bookings')) return Response.json([{ value: bookings }]);
    const rows = [];
    if (value.includes('nail-japan-settings')) rows.push({ key: 'nail-japan-settings', value: { email: 'owner@example.com' } });
    if (value.includes('nail-japan-accounts-v1')) rows.push({ key: 'nail-japan-accounts-v1', value: accounts });
    if (value.includes('nail-japan-staff')) rows.push({ key: 'nail-japan-staff', value: staff });
    return Response.json(rows);
  }
  throw new Error(`Unexpected fetch: ${value}`);
};

const bookingRoute = await import('../../app/api/bookings/route.js');
const assignmentRoute = await import('../../app/api/booking-assignment/route.js');
const book = async (booking) => (await bookingRoute.POST(new Request('https://salon.example.com/api/bookings', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ bookings: [booking] }) }))).json();
const base = { date: '2099-11-02', day: 2, start: '10:00', end: '11:00', language: 'vi', service: 'Gel Nail', staff: 'Chưa phân công', staffId: '', source: 'direct', status: 'CONFIRMED' };
const saved = (id) => bookings.find((item) => item.id === id);

// 1. Somebody is free: assigned at once, only the customer is emailed.
assert.equal((await book({ ...base, id: 'web-test-1', customer: 'First Customer', email: 'first@example.com', accessToken: 'a'.repeat(64) })).ok, true);
assert.equal(saved('web-test-1').staff, 'Mai');
assert.equal(saved('web-test-1').approvalStatus, 'AUTO_ASSIGNED');
assert.equal(emails.length, 1);
assert.deepEqual(emails[0].to, ['first@example.com']);
assert.match(emails[0].html, /Hẹn bạn tại salon!/);

// 2. Nobody is free: the booking waits and the management gets the link.
assert.equal((await book({ ...base, id: 'web-test-2', customer: 'Second Customer', email: 'second@example.com', accessToken: 'b'.repeat(64) })).ok, true);
assert.equal(saved('web-test-2').assignmentStatus, 'PENDING_ASSIGNMENT');
assert.equal(emails.length, 2);
assert.deepEqual([...emails[1].to].sort(), ['manager@example.com', 'owner@example.com']);
const token = decodeURIComponent(emails[1].html.match(/assign-booking\?token=([^"&]+)/)[1]);

const detail = await (await assignmentRoute.GET(new Request(`https://salon.example.com/api/booking-assignment?token=${encodeURIComponent(token)}`))).json();
assert.equal(detail.booking.id, 'web-test-2');
assert.equal(detail.staff[0].name, 'Mai');
assert.equal(detail.staff[0].busy, true);
const assign = async () => { const response = await assignmentRoute.POST(new Request('https://salon.example.com/api/booking-assignment', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, staffId: 'staff-1' }) })); return { status: response.status, ...await response.json() }; };
assert.equal((await assign()).status, 409, 'a busy staff member cannot be double-booked');
assert.equal(emails.length, 2);

// 3. The first customer cancels, so the owner can assign Mai; the customer is emailed.
bookings = bookings.map((item) => item.id === 'web-test-1' ? { ...item, status: 'CANCELLED' } : item);
assert.equal((await assign()).ok, true);
assert.equal(saved('web-test-2').staff, 'Mai');
assert.equal(saved('web-test-2').assignmentStatus, 'ASSIGNED');
assert.equal(saved('web-test-2').approvalStatus, 'OWNER_CONFIRMED');
assert.equal(emails.length, 3);
assert.deepEqual(emails[2].to, ['second@example.com']);
assert.match(emails[2].html, /Hẹn bạn tại salon!/);
assert.doesNotMatch(emails[2].html, /Chọn nhân viên khác \/ Không chỉ định/);
console.log('PASS free staff -> auto-assigned, customer confirmation only');
console.log('PASS full salon -> pending, owner and manager get a signed assignment link');
console.log('PASS double booking refused; owner assignment confirms the customer');

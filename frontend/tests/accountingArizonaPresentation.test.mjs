import test from 'node:test';
import assert from 'node:assert/strict';
import {readSource} from './helpers/readSource.mjs';
import {formatBusinessDate,formatArizonaTimestamp,parseUtcInstant} from '../src/dateDisplay.mjs';
import {capturedLabel} from '../src/accounting/accountingContracts.mjs';
import {resolveTeamBadge,teamIdentityMap} from '../src/teamBadgeIdentity.js';
const source = name => readSource(new URL('../src/'+name,import.meta.url),'utf8');
test('calendar dates keep their recorded day even at UTC midnight',()=>{
  for (const value of ['2026-12-09','2026-12-09T00:00:00Z','2026-12-09 00:00:00.0000000']) assert.equal(formatBusinessDate(value),'Dec 9, 2026');
  assert.equal(formatBusinessDate('2024-02-29'),'Feb 29, 2024');
  for (const value of [null,'','2026-02-29','2026-13-01','bad']) assert.equal(formatBusinessDate(value),'—');
});
test('UTC timestamps use Phoenix (UTC-7) in winter and summer, with year and minutes',()=>{
  for (const value of ['2026-12-09T03:42:12.123Z','2026-12-09 03:42:12.1234567','2026-12-08T20:42:12-07:00','2026-12-09T03:42:12+00:00']) assert.match(formatArizonaTimestamp(value),/^Dec 8, 2026, 8:42 PM AZ$/);
  assert.match(formatArizonaTimestamp('2026-07-01T06:00:00Z'),/^Jun 30, 2026, 11:00 PM AZ$/);
  for (const value of [null,'','bad','2026-02-30T12:00:00Z','2026-12-09']) assert.equal(formatArizonaTimestamp(value),'—');
});
test('snapshot chooses latest real instant, not lexical timestamp or browser timezone',()=>{
  assert.equal(capturedLabel([{capturedAtUtc:'2026-12-09T03:42:00Z'},{capturedAtUtc:'2026-12-08T22:00:00-07:00'},{capturedAtUtc:'invalid'}]),'Dec 8, 2026, 10:00 PM AZ');
  assert.equal(capturedLabel([{capturedAtUtc:null}]),'Not recorded');
  assert.ok(parseUtcInstant('2026-12-09T03:42:00')>parseUtcInstant('2026-12-08T19:42:00-07:00'));
});
test('all Accounting displays use the common calendar and UTC formatting',()=>{
  const projects=source('accounting/AccountingProjects.jsx'), report=source('accounting/AccountingReport.jsx'), tickets=source('accounting/AccountingWorkspace.jsx');
  assert.match(projects,/formatArizonaTimestamp\(row.reviewedAtUTC\)/);
  assert.match(projects,/reportDate\(row.anticipatedStartDate\)/);
  assert.match(projects,/reportDate\(row.completionDate\)/);
  assert.match(report,/formatBusinessDate as reportDate/);
  assert.match(tickets,/formatArizonaTimestamp as formatDateTime/);
  assert.match(tickets,/formatDateTime\(entry.changedAtUtc\)/);
  assert.match(tickets,/updatedAtUtc: "utcInstant"/);
  assert.match(tickets,/return \(aTime - bTime\) \* multiplier/);
  assert.match(tickets,/endDate && hour === 23 && minute === 59 && second >= 59/);
  assert.doesNotMatch(projects,/\.toLocaleString\(/);
});
test('Accounting uses same exact names, colors and initials as Active Projects',()=>{
  const items=[{pm:' PM Example ',pmInitials:'P1',pmHexColor:'#FF6000'},{pm:'PE Example',pmInitials:'E2',pmHexColor:'#FFCC00'},{pm:'Duplicate',pmInitials:'D1',pmHexColor:'#123456'},{pm:'duplicate',pmInitials:'D2',pmHexColor:'#987654'}];
  const identities=teamIdentityMap(items);
  assert.deepEqual(resolveTeamBadge('pm example',null,null,identities),{initials:'P1',color:'#FF6000'});
  assert.deepEqual(resolveTeamBadge('PE Example',null,null,identities),{initials:'E2',color:'#FFCC00'});
  assert.equal(resolveTeamBadge('duplicate',null,null,identities).color,null);
  assert.match(source('accounting/AccountingProjects.jsx'),/useTeamBadgeDirectory\(user\?\.eid,projects.enabled,'accounting'\)/);
  assert.match(source('accounting/AccountingProjects.jsx'),/<ProjectTeamBadges compact teamIdentityByName=\{teamIdentityByName\}/);
  assert.match(source('useTeamBadgeDirectory.js'),/scope === 'accounting' \? '\/api\/accounting\/reference\/team-badges' : '\/api\/bid-log\/reference\/pm-badges'/);
});

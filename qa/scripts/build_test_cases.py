"""Generates qa/docs/test-cases.xlsx (+ .csv). Status is Pass only where an automated test in this repo verifies it.
Run: python3 build_test_cases.py [--integration-pass]   (needs openpyxl)"""
import csv, sys, pathlib
INT = '--integration-pass' in sys.argv   # set once `npm test` (integration suite) has actually passed
H = ['ID','Module','Title','Preconditions','Steps','Expected','Priority','Status','Verified by']
C, J, I = 'Cypress E2E (3 viewports)', 'Jest unit', 'Node integration suite (tests/*.test.mjs)'
R = [
('TC-001','Signup','Valid signup creates account + ₹50 bonus','Fresh mobile no.; backend up','Open /auth > Sign up; enter username, 10-digit phone, password>=6, tick 18+; submit','Account created, welcome toast, ₹50 bonus credited, redirected home','High','Not Run',''),
('TC-002','Signup','Sign-up form validation (username, short password, 18+ consent)','On /auth','Switch to Sign up; enter phone + 3-char password; submit','Inline errors: Choose a username / Use at least 6 characters / confirm 18+','High','Pass',C),
('TC-003','Signup','Referral code is upper-cased and capped at 12 chars','On Sign up tab','Type "rahul7qxabcdefgh" in referral field','Value becomes RAHUL7QXABCD','Low','Pass',C),
('TC-004','Signup','Welcome bonus only for accounts < 24h old','Account older than 24h','Call POST signup-bonus','400 "only for new accounts"','Medium','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-005','Login','Empty sign-in is blocked with inline validation','On /auth','Click Sign in with empty fields','Phone and password errors shown, no request sent','High','Pass',C),
('TC-006','Login','Phone field strips non-digits, max 10 digits','On /auth','Type "98a76-54321099"','Field shows 9876543210','Medium','Pass',C),
('TC-007','Login','Phone must start with 6-9','On /auth','Enter 1234567890 + password; submit','Error: Enter a valid 10-digit mobile number','Medium','Pass',C),
('TC-008','Login','Wrong credentials show friendly error','Backend rejects login','Enter valid-format phone + wrong password','"Wrong mobile number or password"','High','Pass',C+' (backend stubbed)'),
('TC-009','Login','Password show/hide toggle','On /auth','Type password; click eye icon','Input type switches password <-> text','Low','Pass',C),
('TC-010','Login','Successful login redirects to lobby/home','Valid account','Sign in with correct credentials','Session created, user lands on app, wallet chip visible','High','Not Run',''),
('TC-011','Auth guard','Anonymous user cannot open /wallet','Logged out','Navigate to /wallet','Redirected to /auth','High','Pass',C+' + Selenium'),
('TC-012','Auth guard','Unknown URL falls back to home','Any','Open /no-such-page','Redirected to /','Low','Pass',C+' + Selenium'),
('TC-013','Wallet','Balance + bonus split shown on wallet page','Signed in, balance ₹250, bonus ₹50','Open /wallet','Total balance 250, Bonus tile shown, empty-history state','High','Pass',C+' (stubbed)'),
('TC-014','Deposit','Deposit below ₹100 is not allowed','Signed in','Wallet > Deposit; enter 99','Continue button disabled','High','Pass',C),
('TC-015','Deposit','Deposit of exactly ₹100 reaches QR/payment step','Signed in','Enter 100; click Continue','UPI QR code shown','High','Pass',C),
('TC-016','Deposit','Deposit amount accepts digits only','Signed in','Type "1a2b3"','Value is 123','Low','Pass',C),
('TC-017','Deposit','Submit deposit with UTR + proof creates pending request','Signed in; real payment not exercised','Complete steps 1-3, upload screenshot, submit','"Deposit requested" confirmation; admin sees pending request','High','Not Run',''),
('TC-018','Withdraw','Withdraw locked until ₹100 qualifying deposit (bonus rule)','Only bonus money, no deposit','Wallet > Withdraw','Button reads "Deposit at least ₹100 to unlock withdrawals" and is disabled','High','Pass',C),
('TC-019','Withdraw','Minimum ₹150 and balance ceiling enforced','Withdrawals unlocked, balance ₹250','Enter 100 then 9999 with UPI id','"Minimum withdrawal is ₹150." / "More than your balance"','High','Pass',C),
('TC-020','Withdraw','Valid withdrawal posts {amount, upiId} and confirms','Unlocked, balance ₹250','Enter 200 + UPI id; submit','POST /api/withdrawals body correct; "Withdrawal requested" shown','High','__WD__',C+' (backend stubbed)'),
('TC-021','Wallet','Debit above balance rejected; balance unchanged','Balance ₹100','Debit ₹100.01','INSUFFICIENT, balance still ₹100','High','Pass',J),
('TC-022','Wallet','Debit of exact balance succeeds (boundary)','Balance ₹100','Debit ₹100','ok, balance 0','Medium','Pass',J),
('TC-023','Wallet','Decimal money math is exact (0.1+0.2)','Balance 0.1','Credit 0.2','0.3','Medium','Pass',J),
('TC-024','KYC','Withdrawal above ₹500 requires approved KYC','KYC status none','Request withdrawal of ₹600','Rejected with KYC-required message','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-025','KYC','KYC document upload page loads for signed-in user','Signed in','Open /kyc','Upload form visible','Medium','Not Run',''),
('TC-026','Matchmaking','Quick match pairs two players with same stake','2 users in queue for ₹100','Both press Play','Both receive matchFound with same room','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-027','Matchmaking','A user cannot be paired with themselves / queue twice','1 user','Join queue twice','Single queue entry, no self-pairing','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-028','Matchmaking','Leaving the queue removes the entry','User queued','Press cancel','Entry removed','Medium','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-029','Lobby','Lobby shows Open and Live battles sections','Signed in','Open /playgames','Both sections visible','High','Pass',C),
('TC-030','Lobby','Bottom tab bar lists Home/Lobby/Play/Wallet/Account','Signed in','Open /','All five tabs visible','Medium','Pass',C),
('TC-031','Ready state','Both players must ready up before game starts','Matched pair','Player A readies; B does not','Game not started until both ready; no fee taken','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-032','Ready state','Room code must be shared in 3 minutes else match cancelled, no deduction','Matched pair','Creator does not share code for 180s','Match cancelled, balances unchanged','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-033','Reconnect','Player can rejoin room after socket drop within 30s','Game running','Kill socket; reconnect with rejoinRoom','Room state restored from Redis','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-034','Reconnect','Room survives server restart (Redis persistence)','Room in Redis','Restart Node; rejoin','Room restored','Medium','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-035','Reconnect','Invalid/missing room code on rejoin is rejected','Any','rejoinRoom with empty code','rejoinError INVALID_ROOM_CODE','Medium','Not Run',''),
('TC-036','Game moves','Room codes normalised (trim + upper-case)','Any','Normalise "  ab12cd "','AB12CD','Low','Pass',J),
('TC-037','Game moves','Room code must be 4-12 alphanumerics','Result reporting','Submit report with code "AB"','400 "Enter the room code (4-12 letters or numbers)"','Medium','Not Run',''),
('TC-038','Settlement','Winner receives 2× stake once; double-settle blocked (409)','Active game, both fees taken','Admin picks winner twice','Winner credited once; 2nd call 409','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-039','Settlement','Dispute state when both players claim win','Both reported "won"','Open admin results','State = disputed, listed first','High','Pass',J),
('TC-040','Settlement','Referrer earns 2% (floored) of referred win, once','Pending referral','Referred user wins ₹200','Referrer +₹4; referral completed; no 2nd payout','Medium','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-041','Settlement','Refund returns each player their stake','Active game','Admin refunds','Both credited stake; status refunded','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-042','Admin','Non-admin cannot call admin endpoints','Normal user token','Call admin results API','403','High','%s'%('Pass' if INT else 'Not Run'),I if INT else ''),
('TC-043','Admin','Admin dashboard route requires login','Logged out','Open /admin','Redirected to /auth','Medium','Not Run',''),
('TC-044','Responsive','Landing page usable on mobile, tablet, desktop','-','Open / at iphone-x, ipad-2, 1280x800','Hero, CTA, stats and games visible at all sizes','Medium','Pass',C),
('TC-045','Cross-browser','Core pages render in Chrome (Firefox not installed, Safari automation disabled on this machine)','Browsers installed','Run Selenium smoke','Landing/auth/guards behave identically','Medium','__SEL__','Selenium'),
]
import json
sel = pathlib.Path(__file__).parent.parent/'selenium'/'last-run.json'
sel_ok = sel.exists() and any(r['status']=='PASSED' for r in json.loads(sel.read_text()))
wd = pathlib.Path(__file__).parent.parent/'docs'/'.wd-pass'  # marker file: created after the Cypress withdraw spec passes
rows=[]
for r in R:
    r=list(r)
    if r[7]=='__WD__': r[7]='Pass' if wd.exists() else 'Not Run'; r[8]=r[8] if wd.exists() else ''
    if r[7]=='__SEL__': r[7]='Pass' if sel_ok else 'Not Run'; r[8]='Selenium (Chrome'+( ', ' + ', '.join(x['browser'].title() for x in json.loads(sel.read_text()) if x['status']=='PASSED' and x['browser']!='chrome') if sel_ok else '')+')' if sel_ok else ''
    rows.append(r)
out = pathlib.Path(__file__).parent.parent/'docs'
with open(out/'test-cases.csv','w',newline='') as f: csv.writer(f).writerows([H]+rows)
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
wb=Workbook(); ws=wb.active; ws.title='Test Cases'; ws.append(H)
for r in rows: ws.append(r)
for c in ws[1]: c.font=Font(bold=True,color='FFFFFF'); c.fill=PatternFill('solid',fgColor='1F4E78')
for col,w in zip('ABCDEFGHI',[9,13,48,32,48,48,9,10,34]): ws.column_dimensions[col].width=w
for row in ws.iter_rows(min_row=2):
    for c in row: c.alignment=Alignment(wrap_text=True,vertical='top')
    row[7].fill=PatternFill('solid',fgColor='C6EFCE' if row[7].value=='Pass' else 'FFEB9C')
ws.freeze_panes='A2'; ws.auto_filter.ref=ws.dimensions
wb.save(out/'test-cases.xlsx')
print(len(rows),'cases;',sum(1 for r in rows if r[7]=='Pass'),'Pass;',sum(1 for r in rows if r[7]=='Not Run'),'Not Run')

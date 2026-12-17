import { VIEWPORTS, stubBackend, visitSignedIn, SUMMARY } from '../support/e2e';

VIEWPORTS.forEach(([vp, label]) => {
  describe(`Wallet [${label}]`, () => {
    beforeEach(() => { stubBackend(); cy.viewport(...[].concat(vp)); });

    it('shows balance, bonus split and empty-history state', () => {
      visitSignedIn('/wallet');
      cy.contains('Total balance', { timeout: 12000 }).should('be.visible');
      cy.get('.balance .amt').should('contain', '250');
      cy.contains('Bonus').should('be.visible');
      cy.contains('No transactions yet').should('be.visible');
    });
    it('withdraw action is locked until welcome-bonus deposit rule is met', () => {
      visitSignedIn('/wallet');
      cy.contains('.quick button', 'Withdraw', { timeout: 12000 }).should('have.class', 'lock').click();
      cy.contains('Deposit at least ₹100 to unlock withdrawals').should('be.visible');
      cy.contains('button', 'Deposit at least').should('be.disabled');
    });
    it('deposit: Continue stays disabled under ₹100 and enables at ₹100', () => {
      visitSignedIn('/wallet?tab=deposit');
      cy.get('#dep-amt', { timeout: 12000 }).type('99');
      cy.contains('button', 'Continue').should('be.disabled');
      cy.get('#dep-amt').clear().type('100');
      cy.contains('button', 'Continue · ₹100').should('be.enabled').click();
      cy.get('img[alt="UPI QR code"]').should('be.visible');
    });
    it('deposit amount input accepts digits only', () => {
      visitSignedIn('/wallet?tab=deposit');
      cy.get('#dep-amt', { timeout: 12000 }).type('1a2b3').should('have.value', '123');
    });
    it('withdraw (unlocked): enforces ₹150 minimum and balance ceiling', () => {
      cy.intercept('http://127.0.0.1:3999/api/wallet/summary', { body: { ...SUMMARY, needsQualifyingDeposit: false, totalDeposited: 100, totalBet: 100, canWithdraw: true } });
      visitSignedIn('/wallet?tab=withdraw');
      cy.get('#wd-amt', { timeout: 12000 }).type('100');
      cy.get('#wd-upi').type('9876543210@ybl');
      cy.contains('button', 'Withdraw').click();
      cy.contains('Minimum withdrawal is ₹150.').should('be.visible');
      cy.get('#wd-amt').clear().type('9999');
      cy.contains('More than your balance').should('be.visible');
    });
    it('withdraw (unlocked): valid request posts to the stubbed API and confirms', () => {
      cy.intercept('http://127.0.0.1:3999/api/wallet/summary', { body: { ...SUMMARY, needsQualifyingDeposit: false, totalDeposited: 100, totalBet: 100, canWithdraw: true } });
      visitSignedIn('/wallet?tab=withdraw');
      cy.get('#wd-amt', { timeout: 12000 }).type('200');
      cy.get('#wd-upi').type('9876543210@ybl');
      cy.contains('Balance after').should('be.visible');
      cy.contains('button', 'Withdraw ₹200').click();
      cy.wait('@withdraw').its('request.body').should('deep.equal', { amount: 200, upiId: '9876543210@ybl' });
      cy.contains('Withdrawal requested').should('be.visible');
    });
  });
});

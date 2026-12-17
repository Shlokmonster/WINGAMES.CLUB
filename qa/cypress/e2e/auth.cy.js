import { VIEWPORTS, stubBackend } from '../support/e2e';

VIEWPORTS.forEach(([vp, label]) => {
  describe(`Auth [${label}]`, () => {
    beforeEach(() => { stubBackend(); cy.viewport(...[].concat(vp)); cy.visit('/auth'); });

    it('defaults to sign-in with phone + password fields', () => {
      cy.contains('h1', 'Welcome back').should('be.visible');
      cy.get('#phone').should('be.visible');
      cy.get('#password').should('have.attr', 'type', 'password');
    });
    it('blocks empty sign-in with inline validation', () => {
      cy.get('button[type=submit]').click();
      cy.contains('Enter a valid 10-digit mobile number').should('be.visible');
      cy.contains('Enter your password').should('be.visible');
    });
    it('phone field strips non-digits and caps at 10 digits', () => {
      cy.get('#phone').type('98a76-54321099').should('have.value', '9876543210');
    });
    it('rejects phone numbers not starting with 6-9', () => {
      cy.get('#phone').type('1234567890');
      cy.get('#password').type('secret1');
      cy.get('button[type=submit]').click();
      cy.contains('Enter a valid 10-digit mobile number').should('be.visible');
    });
    it('password visibility toggle works', () => {
      cy.get('#password').type('abc123');
      cy.get('button.eye').click();
      cy.get('#password').should('have.attr', 'type', 'text');
    });
    it('shows friendly error for wrong credentials (stubbed 400)', () => {
      cy.get('#phone').type('9876543210');
      cy.get('#password').type('wrongpass');
      cy.get('button[type=submit]').click();
      cy.contains('Wrong mobile number or password').should('be.visible');
    });
    it('sign-up tab validates username, short password and age consent', () => {
      cy.contains('[role=tab]', 'Sign up').click();
      cy.contains('h1', 'Create your account').should('be.visible');
      cy.get('#phone').type('9876543210');
      cy.get('#password').type('123');
      cy.get('button[type=submit]').click();
      cy.contains('Choose a username').should('be.visible');
      cy.contains('Use at least 6 characters').should('be.visible');
      cy.contains('Please confirm you are 18+').should('be.visible');
    });
    it('referral code is upper-cased and capped at 12 chars', () => {
      cy.contains('[role=tab]', 'Sign up').click();
      cy.get('#ref').type('rahul7qxabcdefgh').should('have.value', 'RAHUL7QXABCD');
    });
  });
});

import { VIEWPORTS, stubBackend } from '../support/e2e';

VIEWPORTS.forEach(([vp, label]) => {
  describe(`Landing page [${label}]`, () => {
    beforeEach(() => { stubBackend(); cy.viewport(...[].concat(vp)); cy.visit('/'); });

    it('shows hero headline, play CTA and rules copy', () => {
      cy.contains('h2', 'Win real cash', { timeout: 10000 }).should('be.visible');
      cy.contains('button', 'Play now').should('be.visible');
      cy.contains('Winner takes 2× the entry fee').should('be.visible');
    });
    it('renders live stats from the (stubbed) API', () => {
      cy.contains('12 players online').should('be.visible');
      cy.contains('Open battles').should('be.visible');
      cy.contains('₹45k').should('be.visible');
    });
    it('lists live and coming-soon games', () => {
      cy.contains('.game', 'Ludo').should('not.be.disabled');
      cy.contains('.game', 'Poker').should('be.disabled');
      cy.contains('.game', 'Rummy').should('be.disabled');
    });
    it('logged-out visitor sees Sign in, and it opens /auth', () => {
      cy.contains('header button', 'Sign in').click();
      cy.location('pathname').should('eq', '/auth');
    });
    it('protected route redirects anonymous users to /auth', () => {
      cy.visit('/wallet');
      cy.location('pathname', { timeout: 10000 }).should('eq', '/auth');
    });
    it('unknown route falls back to home', () => {
      cy.visit('/this-does-not-exist');
      cy.location('pathname').should('eq', '/');
    });
  });
});

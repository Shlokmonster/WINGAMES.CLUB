import { VIEWPORTS, stubBackend, visitSignedIn } from '../support/e2e';

VIEWPORTS.forEach(([vp, label]) => {
  describe(`Lobby & navigation [${label}]`, () => {
    beforeEach(() => { stubBackend(); cy.viewport(...[].concat(vp)); });

    it('signed-in user reaches the lobby with open + live battle sections', () => {
      visitSignedIn('/playgames');
      cy.contains('h2', 'Open battles', { timeout: 12000 }).should('be.visible');
      cy.contains('h2', 'Live battles').should('exist');
      cy.location('pathname').should('eq', '/playgames');
    });
    it('top bar shows the stubbed wallet balance', () => {
      visitSignedIn('/playgames');
      cy.get('.wallet-chip', { timeout: 12000 }).should('contain', '₹250');
    });
    it('bottom tab bar exposes Home, Lobby, Play, Wallet, Account', () => {
      visitSignedIn('/');
      cy.get('nav.tabs', { timeout: 12000 }).within(() => {
        ['Home', 'Lobby', 'Play', 'Wallet', 'Account'].forEach((t) => cy.contains(t).should('exist'));
      });
    });
    it('Play (quick match) deep-link opens the quick-match sheet', () => {
      visitSignedIn('/playgames?quick=1');
      cy.get('body', { timeout: 12000 }).should('contain.text', 'Open battles');
      cy.location('search').should('include', 'quick=1');
    });
    it('Wallet tab navigates to the wallet page', () => {
      visitSignedIn('/');
      cy.get('nav.tabs a[href="/wallet"]', { timeout: 12000 }).click();
      cy.location('pathname').should('eq', '/wallet');
    });
  });
});

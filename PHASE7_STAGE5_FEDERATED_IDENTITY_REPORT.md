# NEXVISION AI — Phase 7 / Stage 5: Federated Identity (OIDC & SAML) Report

**Organization:** NEXVISION TECHNOLOGIES (PVT) LTD  
**Scope:** OIDC PKCE + JWKS Verification Boundary & SAML 2.0 Architecture  

## 1. OIDC Integration Boundary (Implemented & Contract-Verified)
- **Endpoints:** `GET /api/v1/auth/oidc/:provider/start` and `POST /api/v1/auth/oidc/:provider/callback`.
- **Security Controls (`securityPrimitives.ts` + `securityService.ts`):**
  - Authorization Code flow with PKCE `S256` (`computePkceChallengeS256`), single-use Redis-backed `state` & `nonce` (`oidc:state:<state>`, 10m TTL).
  - `verifyOidcIdToken`: Verifies `RS256`/`ES256` JWT signature against configured `jwksJson` via `node:crypto.createPublicKey`/`createVerify`, strictly validating `iss`, `aud`, `exp`, `nonce`, and `sub`.
  - Prevents unsafe account takeover: when `FederatedIdentityProvider.allowAutoLink === false` (default), unlinked subjects are rejected (`403`); when enabled, requires `email_verified === true` and active organization membership if org-scoped.
- **Limitation:** Tested against local RS256 keypairs; live enterprise IdP SSO requires configuring a real `FederatedIdentityProvider` and authorization-code exchange endpoint.

## 2. SAML 2.0 Architecture Boundary (Documented Only — No Fake SAML)
- NEXVISION AI does not implement a fake SAML login flow or accept unsigned assertions.
- Production SAML 2.0 support will require: SP entity ID & ACS URL configuration, IdP X.509 certificate pinning, XMLDSig signature verification (assertion & response), `AudienceRestriction`, `Recipient`, `InResponseTo` replay cache, `NotBefore`/`NotOnOrAfter` window checks, `NameID` -> `FederatedIdentity` mapping, and organization membership checks.

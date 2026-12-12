# Potato (single sign-on): rules for apps that use it

- Internal apps sign users in through Potato. Never build custom username/password auth, sessions or login routes.
- Flow: the frontend redirects the browser to `<API_BASE_URL>/auth/potato`. After sign-in the backend redirects back to the frontend with `?authToken=...`. The frontend posts the token to `<API_BASE_URL>/auth/set-tokens` and then loads the user profile.
- Logout is `POST /auth/logout`. A protected route checks the profile and redirects to `/login` when it is missing.
- For automated tests use the test-login route (`POST /auth/test-login`) instead of the real provider.

/**
 * TetherFlow Google Cloud Configuration
 * 
 * SETUP INSTRUCTIONS:
 * 1. Go to Google Cloud Console > APIs & Services > Credentials.
 * 2. Create an OAuth 2.0 Client ID with Application Type: Android.
 * 3. Package name: com.aeroshutter
 * 4. SHA-1 certificate fingerprint:
 *    Run `cd android && ./gradlew signingReport` in your terminal to get the SHA-1
 *    for your debug and release keys.
 * 5. Paste the generated Client ID below:
 */

export const GOOGLE_OAUTH = {
  // Replace this constant with your production Android OAuth Client ID from Google Cloud Console
  clientId: '939641947148-fri6s0656fg5gada0jdklr0pbbtopc3k.apps.googleusercontent.com',
  redirectUri: 'com.aeroshutter://oauth2redirect',
  scopes: [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/userinfo.email',
    'openid',
  ].join(' '),
};

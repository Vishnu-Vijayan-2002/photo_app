/**
 * TetherFlow Google Account Connection Modal
 * Provides 1-click Google OAuth 2.0 PKCE sign-in, direct token authentication,
 * hardware Keystore token persistence, and live Google Drive storage quota verification.
 */

import React, { useState } from 'react';
import { View, Text, TextInput, StyleSheet, TouchableOpacity, ScrollView } from 'react-native';
import { useApp } from '../../context/AppContext';
import { useUpload } from '../../context/UploadContext';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import { GoogleAvatar } from '../common/GoogleAvatar';

interface Props {
  visible: boolean;
  onClose: () => void;
}

export const GoogleAccountModal: React.FC<Props> = ({ visible, onClose }) => {
  const { theme } = useApp();
  const { account, connectAccountWithToken, startGoogleOAuth, refreshStorageQuota, signOutAccount } = useUpload();
  const [tokenInput, setTokenInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isError, setIsError] = useState(false);
  const [showManualInput, setShowManualInput] = useState(false);

  const formatBytes = (bytes: number): string => {
    if (!bytes || bytes <= 0) return '0 MB';
    if (bytes >= 1024 * 1024 * 1024) {
      return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
    }
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  };

  const handleStartOAuth = async () => {
    setIsLoading(true);
    setStatusMessage('Opening Google Sign-In in browser...');
    setIsError(false);

    try {
      await startGoogleOAuth();
      setStatusMessage('Please complete authorization in your browser.');
      setIsLoading(false);
    } catch (err: any) {
      setIsLoading(false);
      setIsError(true);
      setStatusMessage(err?.message || 'Could not launch Google Sign-In');
    }
  };

  const handleConnectWithToken = async () => {
    if (!tokenInput.trim()) {
      setIsError(true);
      setStatusMessage('Please enter a valid Google OAuth access token');
      return;
    }

    setIsLoading(true);
    setStatusMessage('Verifying token with Google Drive v3 API...');
    setIsError(false);

    try {
      await connectAccountWithToken(tokenInput.trim());
      setIsLoading(false);
      setStatusMessage('Real Google Drive Account verified and linked!');
      setTimeout(() => {
        onClose();
        setStatusMessage(null);
        setTokenInput('');
      }, 1000);
    } catch (err: any) {
      setIsLoading(false);
      setIsError(true);
      setStatusMessage(err?.message || 'Could not verify token with Google');
    }
  };

  const handleRefreshQuota = async () => {
    setIsLoading(true);
    try {
      await refreshStorageQuota();
      setStatusMessage('Storage quota updated from Google Drive.');
      setTimeout(() => setStatusMessage(null), 2000);
    } catch {
      setStatusMessage('Failed to refresh quota.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAccount();
    onClose();
  };

  const quota = account?.storageQuota;
  const limitBytes = quota?.limitBytes || 16106127360;
  const usageBytes = quota?.usageBytes || 0;
  const usagePercent = limitBytes > 0 ? Math.min(100, Math.round((usageBytes / limitBytes) * 100)) : 0;

  return (
    <Modal visible={visible} onClose={onClose} title="Google Drive Cloud Account">
      <ScrollView showsVerticalScrollIndicator={false}>
        {account ? (
          <View style={styles.connectedContainer}>
            <View style={styles.userRow}>
              <GoogleAvatar
                photoUrl={account.photoUrl}
                displayName={account.displayName}
                size={54}
              />

              <View style={styles.userInfo}>
                <Text style={[styles.userName, { color: theme.colors.textPrimary }]}>
                  {account.displayName}
                </Text>
                <Text style={[styles.userEmail, { color: theme.colors.textSecondary }]}>
                  {account.email}
                </Text>
                <View style={styles.badgeRow}>
                  <Badge label="LIVE GOOGLE DRIVE" variant="success" size="sm" />
                  <Badge label="KEYSTORE ENCRYPTED" variant="secondary" size="sm" />
                </View>
              </View>
            </View>

            {/* Real Storage Quota Card */}
            <View style={[styles.quotaCard, { backgroundColor: theme.colors.surfaceActive, borderColor: theme.colors.border }]}>
              <View style={styles.quotaHeader}>
                <Text style={[styles.quotaTitle, { color: theme.colors.textPrimary }]}>
                  Google Drive Storage Space
                </Text>
                <TouchableOpacity onPress={handleRefreshQuota} disabled={isLoading}>
                  <Text style={[styles.refreshText, { color: theme.colors.primary }]}>
                    {isLoading ? 'Refreshing...' : '🔄 Refresh'}
                  </Text>
                </TouchableOpacity>
              </View>

              <View style={styles.progressBarTrack}>
                <View
                  style={[
                    styles.progressBarFill,
                    {
                      width: `${usagePercent}%`,
                      backgroundColor: usagePercent > 90 ? theme.colors.error : theme.colors.primary,
                    },
                  ]}
                />
              </View>

              <View style={styles.quotaNumbersRow}>
                <Text style={[styles.quotaNumbers, { color: theme.colors.textSecondary }]}>
                  {formatBytes(usageBytes)} used of {formatBytes(limitBytes)} ({usagePercent}%)
                </Text>
              </View>

              {quota?.usageInDriveBytes !== undefined ? (
                <View style={styles.quotaDetailRow}>
                  <Text style={[styles.quotaDetailText, { color: theme.colors.textMuted }]}>
                    📁 Drive Files: {formatBytes(quota.usageInDriveBytes)}
                  </Text>
                  <Text style={[styles.quotaDetailText, { color: theme.colors.textMuted }]}>
                    🗑️ Trash: {formatBytes(quota.usageInTrashBytes || 0)}
                  </Text>
                </View>
              ) : null}
            </View>

            <View style={[styles.securityNotice, { backgroundColor: theme.colors.surfaceActive }]}>
              <Text style={[styles.securityTitle, { color: theme.colors.textPrimary }]}>
                🔒 Hardware Keystore Active
              </Text>
              <Text style={[styles.securityText, { color: theme.colors.textSecondary }]}>
                Tokens are encrypted in Android Keystore (AES-256-GCM). Uploads target the 'TetherFlow / [Session Name]' folder.
              </Text>
            </View>

            <Button
              title="Disconnect Google Account"
              variant="danger"
              size="md"
              onPress={handleSignOut}
              style={styles.signOutBtn}
            />
          </View>
        ) : (
          <View style={styles.connectContainer}>
            <Text style={[styles.subtitle, { color: theme.colors.textSecondary }]}>
              Connect your Google Drive account to enable instant, automatic background RAW & JPEG tethered cloud backup.
            </Text>

            <Button
              title="🚀 1-Tap Google Sign-In"
              variant="primary"
              size="md"
              onPress={handleStartOAuth}
              loading={isLoading}
              style={styles.oauthBtn}
            />

            <TouchableOpacity
              onPress={() => setShowManualInput(!showManualInput)}
              style={styles.toggleManualBtn}
            >
              <Text style={[styles.toggleManualText, { color: theme.colors.primary }]}>
                {showManualInput ? '▲ Hide Direct Token Entry' : '▼ Or Connect with OAuth Token'}
              </Text>
            </TouchableOpacity>

            {showManualInput ? (
              <View style={styles.manualInputSection}>
                <Text style={[styles.inputLabel, { color: theme.colors.textMuted }]}>
                  PASTE GOOGLE ACCESS TOKEN (ya29...)
                </Text>
                <TextInput
                  placeholder="Paste ya29... token here"
                  placeholderTextColor={theme.colors.textMuted}
                  value={tokenInput}
                  onChangeText={setTokenInput}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[
                    styles.input,
                    {
                      backgroundColor: theme.colors.surfaceActive,
                      borderColor: theme.colors.border,
                      color: theme.colors.textPrimary,
                    },
                  ]}
                />

                <Button
                  title="✓ Link Account & Verify Drive Space"
                  variant="secondary"
                  size="md"
                  onPress={handleConnectWithToken}
                  loading={isLoading}
                  style={styles.verifyBtn}
                />
              </View>
            ) : null}

            {statusMessage ? (
              <Text style={[styles.statusText, { color: isError ? theme.colors.error : theme.colors.success }]}>
                {statusMessage}
              </Text>
            ) : null}
          </View>
        )}
      </ScrollView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  connectedContainer: {
    paddingVertical: 10,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  userInfo: {
    flex: 1,
  },
  userName: {
    fontSize: 16,
    fontWeight: '700',
  },
  userEmail: {
    fontSize: 13,
    marginTop: 2,
  },
  badgeRow: {
    flexDirection: 'row',
    gap: 6,
    marginTop: 6,
  },
  quotaCard: {
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 14,
  },
  quotaHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  quotaTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  refreshText: {
    fontSize: 12,
    fontWeight: '600',
  },
  progressBarTrack: {
    height: 8,
    borderRadius: 4,
    backgroundColor: 'rgba(255,255,255,0.1)',
    overflow: 'hidden',
    marginBottom: 8,
  },
  progressBarFill: {
    height: '100%',
    borderRadius: 4,
  },
  quotaNumbersRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  quotaNumbers: {
    fontSize: 12,
    fontWeight: '500',
  },
  quotaDetailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 4,
    borderTopWidth: 1,
    borderTopColor: 'rgba(255,255,255,0.05)',
    paddingTop: 6,
  },
  quotaDetailText: {
    fontSize: 11,
  },
  securityNotice: {
    padding: 12,
    borderRadius: 10,
    marginBottom: 16,
  },
  securityTitle: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 4,
  },
  securityText: {
    fontSize: 12,
    lineHeight: 16,
  },
  signOutBtn: {
    marginTop: 8,
  },
  connectContainer: {
    paddingVertical: 10,
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 16,
  },
  oauthBtn: {
    marginBottom: 14,
  },
  toggleManualBtn: {
    alignItems: 'center',
    paddingVertical: 8,
    marginBottom: 12,
  },
  toggleManualText: {
    fontSize: 13,
    fontWeight: '600',
  },
  manualInputSection: {
    marginTop: 4,
    marginBottom: 12,
  },
  inputLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  input: {
    height: 46,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 12,
    fontSize: 14,
    marginBottom: 12,
  },
  verifyBtn: {
    marginBottom: 12,
  },
  statusText: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 6,
    marginBottom: 6,
    fontWeight: '500',
  },
});

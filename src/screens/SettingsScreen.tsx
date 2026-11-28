/**
 * AeroShutter Settings Screen
 * Preferences for cloud sync, network restrictions, workflow mode, auto-apply presets, and camera protocols.
 */

import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, Switch, ScrollView, TouchableOpacity, Alert } from 'react-native';
import { useApp } from '../context/AppContext';
import { Header } from '../components/common/Header';
import { Card } from '../components/common/Card';
import { Button } from '../components/common/Button';
import { uploadQueueManager } from '../services/queue/UploadQueueManager';
import { googleAuthService } from '../services/cloud/GoogleAuthService';
import { presetManager, WorkflowMode } from '../services/preset/PresetManager';
import { PhotoPreset } from '../types/preset';

export const SettingsScreen: React.FC = () => {
  const { theme, isDark, toggleTheme, settings, updateSettings } = useApp();

  const [workflowMode, setWorkflowModeState] = useState<WorkflowMode>(presetManager.getWorkflowMode());
  const [autoApplyPresetId, setAutoApplyPresetIdState] = useState<string | null>(
    presetManager.getAutoApplyPresetId()
  );
  const [presets, setPresets] = useState<PhotoPreset[]>(presetManager.getAllPresets());

  useEffect(() => {
    const unsub = presetManager.subscribe(() => {
      setWorkflowModeState(presetManager.getWorkflowMode());
      setAutoApplyPresetIdState(presetManager.getAutoApplyPresetId());
      setPresets(presetManager.getAllPresets());
    });
    return unsub;
  }, []);

  const handleWifiToggle = (val: boolean) => {
    updateSettings({ uploadOnlyOnWifi: val });
    uploadQueueManager.setWifiOnly(val);
  };

  const handleWorkflowChange = async (mode: WorkflowMode) => {
    if (workflowMode === 'MANUAL' && (mode === 'DIRECT_TO_CLOUD' || mode === 'EDIT_THEN_UPLOAD')) {
      Alert.alert(
        'Automatic Cloud Upload',
        'Photos will be uploaded to your Google Drive automatically upon camera capture. Do you want to enable this?',
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Enable',
            style: 'default',
            onPress: async () => {
              setWorkflowModeState(mode);
              await presetManager.setWorkflowMode(mode);
            },
          },
        ]
      );
      return;
    }
    setWorkflowModeState(mode);
    await presetManager.setWorkflowMode(mode);
  };

  const handleAutoApplyToggle = async (val: boolean) => {
    const nextId = val ? (presets[1]?.id || presets[0]?.id || null) : null;
    setAutoApplyPresetIdState(nextId);
    await presetManager.setAutoApplyPresetId(nextId);
  };

  const handleSelectAutoPreset = async (id: string) => {
    setAutoApplyPresetIdState(id);
    await presetManager.setAutoApplyPresetId(id);
  };

  const isAutoApplyActive = autoApplyPresetId !== null;

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.background }]}>
      <Header title="Settings" subtitle="App Preferences & Configuration" />

      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {/* Workflow Mode & Auto-Apply Presets (Step 6 & 7) */}
        <Card style={styles.card}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>
            CAPTURE WORKFLOW & PRESET AUTOMATION
          </Text>

          {/* Workflow Mode Selection */}
          <View style={styles.settingBlock}>
            <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>
              Capture Workflow Policy
            </Text>
            <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
              Determines automatic cloud queuing behavior upon camera shutter capture
            </Text>

            <View style={styles.segmentedContainer}>
              {(
                [
                  { key: 'MANUAL', label: 'Manual' },
                  { key: 'DIRECT_TO_CLOUD', label: 'Direct Cloud' },
                  { key: 'EDIT_THEN_UPLOAD', label: 'Auto-Grade' },
                ] as { key: WorkflowMode; label: string }[]
              ).map((tab) => {
                const isSelected = workflowMode === tab.key;
                return (
                  <TouchableOpacity
                    key={tab.key}
                    onPress={() => handleWorkflowChange(tab.key)}
                    style={[
                      styles.segmentBtn,
                      {
                        backgroundColor: isSelected ? theme.colors.primary : '#1E232B',
                        borderColor: isSelected ? theme.colors.primary : '#2E3540',
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentText,
                        {
                          color: isSelected ? '#000000' : theme.colors.textSecondary,
                          fontWeight: isSelected ? '700' : '500',
                        },
                      ]}
                    >
                      {tab.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.workflowSummaryText, { color: theme.colors.textMuted }]}>
              {workflowMode === 'MANUAL' && '• MANUAL: Shots arrive in gallery; zero auto-uploading without user tap.'}
              {workflowMode === 'DIRECT_TO_CLOUD' &&
                '• DIRECT_TO_CLOUD: Instant high-speed upload of raw original to Google Drive.'}
              {workflowMode === 'EDIT_THEN_UPLOAD' &&
                '• AUTO-GRADE: Applies selected preset immediately on capture and queues graded JPEG.'}
            </Text>
          </View>

          {/* Auto-Apply Default Preset */}
          <View style={[styles.settingRow, { borderTopColor: theme.colors.border, borderTopWidth: 1 }]}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>
                Auto-Apply Preset on Capture
              </Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Hardware GPU pipeline grades incoming shots with selected preset in background
              </Text>
            </View>
            <Switch
              value={isAutoApplyActive}
              onValueChange={handleAutoApplyToggle}
              trackColor={{ false: '#767577', true: theme.colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>

          {/* Preset Picker Dropdown Strip when Auto-Apply is active */}
          {isAutoApplyActive ? (
            <View style={styles.presetSelectionBlock}>
              <Text style={[styles.presetSelectLabel, { color: theme.colors.textMuted }]}>
                ACTIVE DEFAULT PRESET:
              </Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.presetListScroll}>
                {presets.map((p) => {
                  const isSelected = autoApplyPresetId === p.id;
                  return (
                    <TouchableOpacity
                      key={p.id}
                      onPress={() => handleSelectAutoPreset(p.id)}
                      style={[
                        styles.presetChip,
                        {
                          backgroundColor: isSelected ? 'rgba(0, 209, 255, 0.15)' : '#181C22',
                          borderColor: isSelected ? theme.colors.primary : '#2A313C',
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.presetChipDot,
                          { backgroundColor: p.previewThumbnailColor || theme.colors.primary },
                        ]}
                      />
                      <Text
                        style={[
                          styles.presetChipText,
                          {
                            color: isSelected ? theme.colors.primary : theme.colors.textPrimary,
                            fontWeight: isSelected ? '700' : '500',
                          },
                        ]}
                      >
                        {p.name}
                      </Text>
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>
            </View>
          ) : null}
        </Card>

        {/* Appearance */}
        <Card style={styles.card}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>APPEARANCE</Text>
          <View style={styles.settingRow}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>OLED Dark Theme</Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Optimized high-contrast dark palette for outdoor shoots and battery preservation
              </Text>
            </View>
            <Switch
              value={isDark}
              onValueChange={toggleTheme}
              trackColor={{ false: '#767577', true: theme.colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>
        </Card>

        {/* Cloud Upload Policy */}
        <Card style={styles.card}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>CLOUD UPLOAD RESTRICTIONS</Text>

          <View style={[styles.settingRow, { borderBottomColor: theme.colors.border, borderBottomWidth: 1 }]}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>Upload on Wi-Fi Only</Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Pause uploads when connected via mobile cellular data to prevent plan overages
              </Text>
            </View>
            <Switch
              value={settings.uploadOnlyOnWifi}
              onValueChange={handleWifiToggle}
              trackColor={{ false: '#767577', true: theme.colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>

          <View style={[styles.settingRow, { borderBottomColor: theme.colors.border, borderBottomWidth: 1 }]}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>Upload RAW Files</Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Include full-resolution RAW files (.ARW, .CR3, .NEF, .RAF) in cloud sync
              </Text>
            </View>
            <Switch
              value={settings.uploadRawFiles}
              onValueChange={(val) => updateSettings({ uploadRawFiles: val })}
              trackColor={{ false: '#767577', true: theme.colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>

          <View style={styles.settingRow}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>Drive Root Folder</Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Current destination: /{settings.googleDriveRootFolder}
              </Text>
            </View>
          </View>
        </Card>

        {/* Embedded FTP Daemon */}
        <Card style={styles.card}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>CAMERA TETHERING PROTOCOL</Text>
          <View style={styles.settingRow}>
            <View style={styles.settingInfo}>
              <Text style={[styles.settingLabel, { color: theme.colors.textPrimary }]}>Auto-Start FTP Daemon</Text>
              <Text style={[styles.settingDesc, { color: theme.colors.textSecondary }]}>
                Automatically launch internal FTP server when app starts on port {settings.ftpServerPort}
              </Text>
            </View>
            <Switch
              value={settings.autoStartFtpServer}
              onValueChange={(val) => updateSettings({ autoStartFtpServer: val })}
              trackColor={{ false: '#767577', true: theme.colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>
        </Card>

        {/* Account & Legal */}
        <Card style={styles.card}>
          <Text style={[styles.sectionTitle, { color: theme.colors.textMuted }]}>ACCOUNT & LEGAL</Text>
          <View style={styles.accountActionRow}>
            <Text style={[styles.accountStatus, { color: theme.colors.textSecondary }]}>
              Logged in as {googleAuthService.getCurrentAccount()?.email || 'Not connected'}
            </Text>
            <Button title="Sign Out" size="sm" variant="outline" onPress={() => googleAuthService.signOut()} />
          </View>

          <View style={[styles.legalBox, { backgroundColor: theme.colors.surfaceActive }]}>
            <Text style={[styles.legalTitle, { color: theme.colors.textPrimary }]}>TETHERFLOW v1.0.0</Text>
            <Text style={[styles.legalText, { color: theme.colors.textMuted }]}>
              Built with React Native, TypeScript, Skia GPU Shaders, Android Kotlin & iOS Swift. Clean-room
              independent implementation engineered for professional photographers.
            </Text>
          </View>
        </Card>
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scroll: {
    paddingVertical: 12,
  },
  card: {
    marginHorizontal: 16,
    marginBottom: 14,
  },
  sectionTitle: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 10,
  },
  settingBlock: {
    paddingVertical: 10,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 12,
  },
  settingInfo: {
    flex: 1,
    marginRight: 16,
  },
  settingLabel: {
    fontSize: 14,
    fontWeight: '600',
  },
  settingDesc: {
    fontSize: 11,
    lineHeight: 15,
    marginTop: 3,
  },
  segmentedContainer: {
    flexDirection: 'row',
    gap: 8,
    marginVertical: 10,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 9,
    borderRadius: 8,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentText: {
    fontSize: 12,
  },
  workflowSummaryText: {
    fontSize: 11,
    lineHeight: 16,
    marginTop: 2,
  },
  presetSelectionBlock: {
    paddingTop: 10,
    paddingBottom: 4,
  },
  presetSelectLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 8,
  },
  presetListScroll: {
    gap: 8,
  },
  presetChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    gap: 6,
  },
  presetChipDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  presetChipText: {
    fontSize: 12,
  },
  accountActionRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  accountStatus: {
    fontSize: 12,
  },
  legalBox: {
    padding: 12,
    borderRadius: 8,
  },
  legalTitle: {
    fontSize: 12,
    fontWeight: '700',
    marginBottom: 4,
  },
  legalText: {
    fontSize: 11,
    lineHeight: 15,
  },
});

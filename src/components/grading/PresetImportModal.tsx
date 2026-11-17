import React, { useState } from 'react';
import { View, Text, TextInput, StyleSheet, TouchableOpacity, NativeModules } from 'react-native';
import { useApp } from '../../context/AppContext';
import { Modal } from '../common/Modal';
import { Button } from '../common/Button';
import { ColorGradingAdjustments } from '../../types/preset';
import { presetManager } from '../../services/preset/PresetManager';
import { ColorGradingEngine } from '../../services/image/ColorGradingEngine';

const { NativeStorageModule } = NativeModules;

interface PresetImportModalProps {
  visible: boolean;
  onClose: () => void;
  currentAdjustments: ColorGradingAdjustments;
  onPresetImported: (presetId: string) => void;
}

export const PresetImportModal: React.FC<PresetImportModalProps> = ({
  visible,
  onClose,
  currentAdjustments,
  onPresetImported,
}) => {
  const { theme } = useApp();
  const [activeTab, setActiveTab] = useState<'SAVE_CURRENT' | 'PASTE_XMP'>('SAVE_CURRENT');
  const [presetName, setPresetName] = useState('');
  const [xmpContent, setXmpContent] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const handleSaveCurrent = async () => {
    if (!presetName.trim()) {
      setError('Please provide a preset name');
      return;
    }

    setIsSubmitting(true);
    try {
      const saved = await presetManager.saveCustomPreset(presetName.trim(), currentAdjustments);
      onPresetImported(saved.id);
      setPresetName('');
      setError(null);
      onClose();
    } catch (err: any) {
      setError('Failed to save preset: ' + (err.message || 'Error'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleImportXmp = async () => {
    if (!xmpContent.trim()) {
      setError('Please paste Lightroom .xmp, .cube, or JSON text');
      return;
    }

    setIsSubmitting(true);
    try {
      if (xmpContent.includes('TITLE') || xmpContent.includes('LUT_3D_SIZE')) {
        const { preset, rgbaData, lutSize } = ColorGradingEngine.parseCubeLut(
          xmpContent,
          presetName || 'Custom 3D LUT'
        );

        const lutPath = `files/luts/${preset.id}.bin`;
        if (NativeStorageModule && typeof NativeStorageModule.writeFileBytes === 'function') {
          let binary = '';
          const len = rgbaData.byteLength;
          for (let i = 0; i < len; i++) {
            binary += String.fromCharCode(rgbaData[i]);
          }
          const b64 = (global as any).btoa ? (global as any).btoa(binary) : Buffer.from(binary, 'binary').toString('base64');
          await NativeStorageModule.writeFileBytes(lutPath, b64, false);
          preset.lutPath = lutPath;
          preset.lutSize = lutSize;
        }

        await presetManager.addImportedPreset(preset);
        onPresetImported(preset.id);
      } else if (xmpContent.trim().startsWith('{')) {
        const imported = ColorGradingEngine.importFromJson(xmpContent);
        if (presetName.trim()) imported.name = presetName.trim();
        await presetManager.addImportedPreset(imported);
        onPresetImported(imported.id);
      } else {
        const imported = ColorGradingEngine.parseXmpPreset(
          xmpContent,
          presetName || 'Imported XMP Preset'
        );
        await presetManager.addImportedPreset(imported);
        onPresetImported(imported.id);
      }

      setXmpContent('');
      setPresetName('');
      setError(null);
      onClose();
    } catch (err: any) {
      setError('Failed to parse preset: ' + (err.message || 'Invalid format'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} onClose={onClose} title="Custom Presets">
      <View style={styles.tabRow}>
        <TouchableOpacity
          onPress={() => {
            setActiveTab('SAVE_CURRENT');
            setError(null);
          }}
          style={[
            styles.tabItem,
            { borderBottomColor: activeTab === 'SAVE_CURRENT' ? theme.colors.primary : 'transparent' },
          ]}
        >
          <Text
            style={[
              styles.tabText,
              { color: activeTab === 'SAVE_CURRENT' ? theme.colors.primary : theme.colors.textSecondary },
            ]}
          >
            Save Current Grade
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => {
            setActiveTab('PASTE_XMP');
            setError(null);
          }}
          style={[
            styles.tabItem,
            { borderBottomColor: activeTab === 'PASTE_XMP' ? theme.colors.primary : 'transparent' },
          ]}
        >
          <Text
            style={[
              styles.tabText,
              { color: activeTab === 'PASTE_XMP' ? theme.colors.primary : theme.colors.textSecondary },
            ]}
          >
            Import .XMP / .CUBE
          </Text>
        </TouchableOpacity>
      </View>

      {error ? (
        <View style={[styles.errorContainer, { backgroundColor: theme.colors.error + '20' }]}>
          <Text style={[styles.errorText, { color: theme.colors.error }]}>{error}</Text>
        </View>
      ) : null}

      {activeTab === 'SAVE_CURRENT' ? (
        <View style={styles.formContainer}>
          <Text style={[styles.label, { color: theme.colors.textSecondary }]}>PRESET NAME</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface,
                color: theme.colors.textPrimary,
                borderColor: theme.colors.border,
              },
            ]}
            placeholder="e.g. My Studio Film Look"
            placeholderTextColor={theme.colors.textMuted}
            value={presetName}
            onChangeText={setPresetName}
          />

          <View style={styles.hintBox}>
            <Text style={[styles.hintText, { color: theme.colors.textMuted }]}>
              This will save your current exposure, tone curve, white balance, and film adjustments into your
              SQLite database for permanent reuse across restarts.
            </Text>
          </View>

          <Button
            title="Save to Library"
            onPress={handleSaveCurrent}
            loading={isSubmitting}
            style={styles.actionBtn}
          />
        </View>
      ) : (
        <View style={styles.formContainer}>
          <Text style={[styles.label, { color: theme.colors.textSecondary }]}>OPTIONAL NAME</Text>
          <TextInput
            style={[
              styles.input,
              {
                backgroundColor: theme.colors.surface,
                color: theme.colors.textPrimary,
                borderColor: theme.colors.border,
              },
            ]}
            placeholder="Leave blank to use profile TITLE"
            placeholderTextColor={theme.colors.textMuted}
            value={presetName}
            onChangeText={setPresetName}
          />

          <Text style={[styles.label, { color: theme.colors.textSecondary, marginTop: 12 }]}>
            PROFILE CONTENT (.XMP, .CUBE, or JSON)
          </Text>
          <TextInput
            style={[
              styles.textArea,
              {
                backgroundColor: theme.colors.surface,
                color: theme.colors.textPrimary,
                borderColor: theme.colors.border,
              },
            ]}
            placeholder="Paste text contents from .xmp, .cube, or exported JSON..."
            placeholderTextColor={theme.colors.textMuted}
            value={xmpContent}
            onChangeText={setXmpContent}
            multiline
            numberOfLines={6}
            textAlignVertical="top"
          />

          <Button
            title="Parse & Save Preset"
            onPress={handleImportXmp}
            loading={isSubmitting}
            style={styles.actionBtn}
          />
        </View>
      )}
    </Modal>
  );
};

const styles = StyleSheet.create({
  tabRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: '#222',
    marginBottom: 16,
  },
  tabItem: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderBottomWidth: 2,
  },
  tabText: {
    fontSize: 13,
    fontWeight: '700',
  },
  formContainer: {
    paddingVertical: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  textArea: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 12,
    height: 120,
    fontFamily: 'monospace',
  },
  hintBox: {
    marginVertical: 14,
    padding: 10,
    borderRadius: 6,
    backgroundColor: 'rgba(255, 255, 255, 0.04)',
  },
  hintText: {
    fontSize: 12,
    lineHeight: 18,
  },
  actionBtn: {
    marginTop: 8,
  },
  errorContainer: {
    padding: 10,
    borderRadius: 6,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 12,
    fontWeight: '600',
  },
});

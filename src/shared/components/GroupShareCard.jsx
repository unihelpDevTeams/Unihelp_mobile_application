import React from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';

export const GROUP_SHARE_THEMES = [
  { key: 'campus', label: 'Campus', colors: ['#0F766E', '#14B8A6'], surface: '#E8F7F4', ink: '#123B38' },
  { key: 'ocean', label: 'Ocean', colors: ['#075985', '#38BDF8'], surface: '#EAF6FC', ink: '#102F43' },
  { key: 'sunrise', label: 'Sunrise', colors: ['#C2410C', '#FB923C'], surface: '#FFF2E8', ink: '#492919' },
  { key: 'grove', label: 'Grove', colors: ['#3F6212', '#84CC16'], surface: '#F2F8E8', ink: '#29391B' },
  { key: 'berry', label: 'Berry', colors: ['#9D174D', '#F472B6'], surface: '#FFF0F6', ink: '#482139' },
];

export const getGroupShareTheme = (key) => GROUP_SHARE_THEMES.find((theme) => theme.key === key) || GROUP_SHARE_THEMES[0];

export default function GroupShareCard({ group, onPress, disabled = false }) {
  if (!group?.id) return null;

  const theme = getGroupShareTheme(group.shareTheme);
  const cover = group.coverUrl || group.cover || '';
  const avatar = group.avatarUrl || group.photoURL || group.avatar || '';
  const name = group.name || 'UniHelp group';
  const memberCount = Math.max(0, Number(group.memberCount) || 0);
  const privacyLabel = group.privacy === 'private' ? 'Private group' : 'Open group';

  return (
    <Pressable
      onPress={() => onPress?.(group.id)}
      disabled={disabled || !onPress}
      accessibilityRole="button"
      accessibilityLabel={`Open ${name}, ${privacyLabel}`}
      style={({ pressed }) => [styles.card, { backgroundColor: theme.surface, borderColor: `${theme.colors[0]}40` }, pressed && styles.pressed]}
    >
      <View style={styles.hero}>
        {cover ? (
          <Image source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" />
        ) : (
          <LinearGradient colors={theme.colors} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
        )}
        <View style={styles.heroWash} />
        <View style={styles.categoryPill}>
          <Ionicons name="people" size={12} color="#FFFFFF" />
          <Text style={styles.categoryText} numberOfLines={1}>{group.category || 'Study group'}</Text>
        </View>
        <View style={styles.privacyPill}>
          <Ionicons name={group.privacy === 'private' ? 'lock-closed' : 'globe-outline'} size={11} color="#FFFFFF" />
          <Text style={styles.privacyText}>{group.privacy === 'private' ? 'PRIVATE' : 'OPEN'}</Text>
        </View>
      </View>

      <View style={styles.body}>
        <View style={styles.identityRow}>
          <View style={[styles.avatar, { borderColor: theme.surface }]}>
            {avatar ? <Image source={{ uri: avatar }} style={styles.avatarImage} resizeMode="cover" /> : <LinearGradient colors={theme.colors} style={styles.avatarFallback}><Ionicons name="people" size={20} color="#FFFFFF" /></LinearGradient>}
          </View>
          <View style={styles.copy}>
            <Text style={[styles.name, { color: theme.ink }]} numberOfLines={1}>{name}</Text>
            <Text style={styles.description} numberOfLines={2}>{group.description || 'Find your people and learn together.'}</Text>
          </View>
        </View>

        <View style={styles.footer}>
          <View style={styles.memberMeta}>
            <Ionicons name="people-outline" size={14} color={theme.colors[0]} />
            <Text style={[styles.memberText, { color: theme.ink }]}>{memberCount.toLocaleString()} {memberCount === 1 ? 'member' : 'members'}</Text>
          </View>
          <View style={[styles.openButton, { backgroundColor: theme.colors[0] }]}>
            <Text style={styles.openButtonText}>View group</Text>
            <Ionicons name="arrow-forward" size={14} color="#FFFFFF" />
          </View>
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { width: '100%', maxWidth: 360, alignSelf: 'flex-start', borderWidth: 1, borderRadius: 16, overflow: 'hidden' },
  pressed: { opacity: 0.88, transform: [{ scale: 0.99 }] },
  hero: { height: 74, position: 'relative', flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', padding: 10, overflow: 'hidden' },
  heroWash: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.22)' },
  categoryPill: { maxWidth: '65%', flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.32)' },
  categoryText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
  privacyPill: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 7, paddingVertical: 5, borderRadius: 999, backgroundColor: 'rgba(0,0,0,0.32)' },
  privacyText: { color: '#FFFFFF', fontSize: 9, fontWeight: '900' },
  body: { padding: 11, gap: 10 },
  identityRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  avatar: { width: 48, height: 48, borderRadius: 14, borderWidth: 2, overflow: 'hidden', backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' },
  avatarImage: { width: '100%', height: '100%' },
  avatarFallback: { width: '100%', height: '100%', alignItems: 'center', justifyContent: 'center' },
  copy: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, fontWeight: '900' },
  description: { color: '#52616B', fontSize: 11, lineHeight: 15, marginTop: 3 },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  memberMeta: { flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 1 },
  memberText: { fontSize: 10.5, fontWeight: '800' },
  openButton: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10 },
  openButtonText: { color: '#FFFFFF', fontSize: 10.5, fontWeight: '900' },
});
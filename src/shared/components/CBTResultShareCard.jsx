import React from 'react';
import { Pressable, Text, View, StyleSheet } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';

export const CBT_RESULT_POST_PREFIX = 'UNIHELP_CBT_RESULT_V1:';

export const encodeCbtResultPost = (result) => `${CBT_RESULT_POST_PREFIX}${JSON.stringify(result || {})}`;

export const decodeCbtResultPost = (content) => {
  if (typeof content !== 'string' || !content.startsWith(CBT_RESULT_POST_PREFIX)) return null;
  try {
    return JSON.parse(content.slice(CBT_RESULT_POST_PREFIX.length));
  } catch (_error) {
    return null;
  }
};

const readinessLabel = (percentage) => {
  if (percentage >= 80) return 'EXAM READY';
  if (percentage >= 50) return 'BUILDING MOMENTUM';
  return 'TIME TO LEVEL UP';
};

export default function CBTResultShareCard({ result = {} }) {
  const router = useRouter();
  const percentage = Math.max(0, Math.min(100, Number(result.percentage) || 0));
  const score = Math.max(0, Number(result.score) || 0);
  const total = Math.max(0, Number(result.total) || 0);
  const stats = [
    { label: 'CORRECT', value: result.correct ?? score, color: '#A8ED68' },
    { label: 'MISSED', value: result.incorrect ?? 0, color: '#FF9B78' },
    { label: 'SKIPPED', value: result.skipped ?? 0, color: '#F6D778' },
  ];

  return (
    <Pressable
      style={styles.card}
      onPress={() => router.push('/cbt')}
      accessibilityRole="link"
      accessibilityLabel={`Open CBT practice. Result: ${percentage}% readiness, ${score} of ${total} correct.`}
    >
      <LinearGradient colors={['#123A35', '#0D6157', '#087B70']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.main}>
        <View style={styles.topRule} />
        <View style={styles.brandRow}>
          <View style={styles.brandMark}><Ionicons name="school" size={17} color="#123A35" /></View>
          <View style={styles.brandCopy}>
            <Text style={styles.brandName}>UNIHELP</Text>
            <Text style={styles.brandMeta}>CBT PRACTICE / READINESS CHECK</Text>
          </View>
          <View style={styles.liveTag}><View style={styles.liveDot} /><Text style={styles.liveText}>PRACTICE</Text></View>
        </View>

        <View style={styles.heroRow}>
          <View style={styles.heroCopy}>
            <Text style={styles.kicker}>{readinessLabel(percentage)}</Text>
            <Text style={styles.headline}>Your exam{ '\n' }readiness</Text>
            {result.candidate ? <Text style={styles.candidate} numberOfLines={1}>PRACTICE BY {String(result.candidate).toUpperCase()}</Text> : null}
            <Text style={styles.course} numberOfLines={2}>{result.course || 'Practice paper'}</Text>
          </View>
          <View style={styles.scoreRing}>
            <Text style={styles.percent}>{percentage}%</Text>
            <Text style={styles.scoreCaption}>READY</Text>
          </View>
        </View>

        <View style={styles.progressTrack}><View style={[styles.progressFill, { width: `${percentage}%` }]} /></View>
        <Text style={styles.scoreLine}>{score} / {total} questions correct{result.time ? `  ·  ${result.time}` : ''}</Text>

        <View style={styles.statsRow}>
          {stats.map((item) => (
            <View key={item.label} style={styles.stat}>
              <Text style={[styles.statValue, { color: item.color }]}>{item.value}</Text>
              <Text style={styles.statLabel}>{item.label}</Text>
            </View>
          ))}
        </View>
        {result.note ? <Text style={styles.note} numberOfLines={2}>“{result.note}”</Text> : null}
      </LinearGradient>

      <View style={styles.cta}>
        <View style={styles.ctaIcon}><Ionicons name="flash" size={18} color="#173B32" /></View>
        <View style={styles.ctaCopy}>
          <Text style={styles.ctaTitle}>Know your level before exam day.</Text>
          <Text style={styles.ctaText}>Practice a paper and find out how ready you are.</Text>
        </View>
        <Ionicons name="arrow-forward-circle" size={25} color="#E25E3E" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  // A share card must keep the width reserved by its chat wrapper.
  card: { width: '100%', alignSelf: 'stretch', flexShrink: 0, overflow: 'hidden', borderRadius: 20, backgroundColor: '#123A35' },
  main: { paddingHorizontal: 18, paddingTop: 16, paddingBottom: 16 },
  topRule: { position: 'absolute', top: 0, left: 0, right: 0, height: 5, backgroundColor: '#F2BE5C' },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  brandMark: { width: 31, height: 31, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: '#B9F27D' },
  brandCopy: { flex: 1 },
  brandName: { color: '#FFFFFF', fontSize: 11, fontWeight: '900' },
  brandMeta: { color: '#B8D7CE', fontSize: 8, fontWeight: '800', marginTop: 2 },
  liveTag: { flexDirection: 'row', alignItems: 'center', gap: 5, borderWidth: 1, borderColor: 'rgba(255,255,255,0.26)', borderRadius: 20, paddingHorizontal: 8, paddingVertical: 5 },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#B9F27D' },
  liveText: { color: '#E8F3ED', fontSize: 8, fontWeight: '900' },
  heroRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 20 },
  heroCopy: { flex: 1, paddingRight: 4 },
  kicker: { color: '#B9F27D', fontSize: 9, fontWeight: '900' },
  headline: { color: '#FFFFFF', fontSize: 25, lineHeight: 28, fontWeight: '900', marginTop: 5 },
  candidate: { color: '#B9F27D', fontSize: 8, fontWeight: '900', marginTop: 5 },
  course: { color: '#D5E8E1', fontSize: 11, lineHeight: 15, fontWeight: '700', marginTop: 7 },
  scoreRing: { width: 84, height: 84, borderRadius: 42, borderWidth: 6, borderColor: '#B9F27D', borderRightColor: 'rgba(255,255,255,0.25)', alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(4,38,34,0.28)' },
  percent: { color: '#FFFFFF', fontSize: 21, fontWeight: '900' },
  scoreCaption: { color: '#CDE6D7', fontSize: 8, fontWeight: '900', marginTop: 1 },
  progressTrack: { height: 5, borderRadius: 4, backgroundColor: 'rgba(255,255,255,0.2)', marginTop: 16, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4, backgroundColor: '#B9F27D' },
  scoreLine: { color: '#D7E9E1', fontSize: 10, fontWeight: '700', marginTop: 7 },
  statsRow: { flexDirection: 'row', borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.18)', marginTop: 14, paddingTop: 11 },
  stat: { flex: 1 },
  statValue: { fontSize: 17, fontWeight: '900' },
  statLabel: { color: '#C5DED5', fontSize: 8, fontWeight: '800', marginTop: 2 },
  note: { color: '#FFFFFF', fontSize: 10, lineHeight: 14, fontWeight: '700', marginTop: 10 },
  cta: { minHeight: 65, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 11, backgroundColor: '#F5F0DC' },
  ctaIcon: { width: 33, height: 33, borderRadius: 11, alignItems: 'center', justifyContent: 'center', backgroundColor: '#D8EDB4' },
  ctaCopy: { flex: 1 },
  ctaTitle: { color: '#173B32', fontSize: 11, fontWeight: '900' },
  ctaText: { color: '#53695E', fontSize: 9, lineHeight: 13, fontWeight: '600', marginTop: 3 },
});

/* expo-video exposes a deliberately mutable player for seeking and playback control. */
/* eslint-disable react-hooks/refs */
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, PanResponder, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import ScreenShell from '../../src/shared/components/ScreenShell';
import { useTheme } from '../../src/shared/theme/ThemeContext';
import { useThemeStyles } from '../../src/shared/theme/createStyles';
import { listLocalStickers, saveLocalSticker } from '../../src/shared/services/localStickers';
import { compressVideoForSticker, MAX_STICKER_VIDEO_BYTES } from '../../src/shared/services/videoCompression';

const MAX_MS = 10000;
const MIN_MS = 500;
const EMOJIS = ['😂', '😭', '🔥', '❤️', '💀', '🙏', '😎', '🥹', '😤', '🤯', '👀', '💯'];
const COLORS = ['#FFFFFF', '#000000', '#FF3B30', '#FFD60A', '#34C759', '#0A84FF'];
const SIZE_SCALE = { small: 0.74, medium: 1, large: 1.3 };
const CROPS = [['Square', 1], ['Portrait', 4 / 5], ['Landscape', 16 / 9]];
const OUTLINE = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]];
const TEXT_LAYER = { x: 0.5, y: 0.84, scale: 1, angle: 0 };
const EMOJI_LAYER = { x: 0.82, y: 0.18, scale: 1, angle: 0 };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

function Caption({ text, color, size, outline, maxWidth }) {
  const base = { fontSize: size, fontWeight: '900', textAlign: 'center' };
  const d = Math.max(1, size / 14);
  return (
    <View style={{ maxWidth, padding: d }}>
      {outline && OUTLINE.map(([x, y], i) => (
        <Text key={i} style={[base, { position: 'absolute', left: d + x * d, right: d - x * d, top: d + y * d, color: color === '#000000' ? '#FFF' : '#000' }]}>{text}</Text>
      ))}
      <Text style={[base, { color }]}>{text}</Text>
    </View>
  );
}

// One finger moves a layer; two fingers resize and rotate it.
function Layer({ value, onChange, onSelect, width, height, children }) {
  const live = useRef({});
  live.current = { value, onChange, onSelect, width, height };
  const start = useRef(null);
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => { start.current = null; live.current.onSelect(); },
    onPanResponderMove: (e) => {
      const [a, b] = e.nativeEvent.touches;
      if (!a) return;
      const point = b
        ? { n: 2, x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2, dist: Math.hypot(b.pageX - a.pageX, b.pageY - a.pageY), ang: Math.atan2(b.pageY - a.pageY, b.pageX - a.pageX) }
        : { n: 1, x: a.pageX, y: a.pageY };
      // Re-anchor when a finger is added or lifted so the layer never jumps.
      if (!start.current || start.current.n !== point.n) { start.current = { ...point, value: live.current.value }; return; }
      const s = start.current;
      onMove(s, point);
    },
  })).current;
  function onMove(s, p) {
    const { width: w, height: h, onChange: change } = live.current;
    change({
      x: clamp(s.value.x + (p.x - s.x) / w, 0, 1),
      y: clamp(s.value.y + (p.y - s.y) / h, 0, 1),
      scale: p.n === 2 ? clamp(s.value.scale * (p.dist / Math.max(s.dist, 1)), 0.4, 3) : s.value.scale,
      angle: p.n === 2 ? s.value.angle + ((p.ang - s.ang) * 180) / Math.PI : s.value.angle,
    });
  }
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', width, height, left: (value.x - 0.5) * width, top: (value.y - 0.5) * height, alignItems: 'center', justifyContent: 'center' }}>
      <View {...pan.panHandlers} style={{ padding: 10, transform: [{ scale: value.scale }, { rotate: `${value.angle}deg` }] }}>{children}</View>
    </View>
  );
}

function Trimmer({ uri, duration, start, end, onChange, colors }) {
  const [playing, setPlaying] = useState(true);
  const [now, setNow] = useState(start);
  const width = useRef(1);
  const live = useRef({});
  live.current = { start, end, duration, onChange };
  const player = useVideoPlayer(uri, (p) => { p.muted = true; p.loop = true; p.play(); });

  useEffect(() => {
    const id = setInterval(() => {
      const ms = player.currentTime * 1000;
      const { start: s, end: e } = live.current;
      if (ms < s - 100 || ms >= e) player.currentTime = s / 1000;
      setNow(clamp(ms, s, e));
    }, 100);
    return () => clearInterval(id);
  }, [player]);

  const makeHandle = (side) => {
    let from = 0;
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => { from = live.current[side]; },
      onPanResponderMove: (_e, g) => {
        const { start: s, end: e, duration: d, onChange: change } = live.current;
        const next = from + (g.dx / width.current) * d;
        const ms = Math.round(side === 'start'
          ? clamp(next, Math.max(0, e - MAX_MS), e - MIN_MS)
          : clamp(next, s + MIN_MS, Math.min(d, s + MAX_MS)));
        change(side === 'start' ? ms : s, side === 'end' ? ms : e);
        player.currentTime = ms / 1000;
      },
    });
  };
  const handles = useRef(null);
  if (!handles.current) handles.current = { start: makeHandle('start'), end: makeHandle('end') };
  const pct = (ms) => `${clamp((ms / duration) * 100, 0, 100)}%`;

  return (
    <View style={{ alignSelf: 'stretch', padding: 14, gap: 12 }}>
      <Pressable accessibilityRole="button" accessibilityLabel={playing ? 'Pause' : 'Play'} onPress={() => { if (playing) player.pause(); else player.play(); setPlaying(!playing); }}>
        <View pointerEvents="none"><VideoView player={player} nativeControls={false} contentFit="contain" style={{ width: '100%', height: 280 }} /></View>
        {!playing && <Ionicons name="play-circle" size={56} color="#FFF" style={{ position: 'absolute', alignSelf: 'center', top: 112 }} />}
      </Pressable>
      <View onLayout={(e) => { width.current = e.nativeEvent.layout.width || 1; }} style={{ height: 44, marginHorizontal: 12, backgroundColor: '#FFFFFF22', borderRadius: 8 }}>
        <View style={{ position: 'absolute', top: 0, bottom: 0, left: pct(start), width: pct(end - start), borderWidth: 2, borderColor: colors.brand }} />
        <View style={{ position: 'absolute', top: 6, bottom: 6, left: pct(now), width: 2, backgroundColor: '#FFF' }} />
        {['start', 'end'].map((side) => (
          <View key={side} {...handles.current[side].panHandlers} accessibilityLabel={`Trim ${side}`} style={{ position: 'absolute', top: 0, bottom: 0, width: 24, marginLeft: -12, left: pct(side === 'start' ? start : end), backgroundColor: colors.brand, borderRadius: 6 }} />
        ))}
      </View>
      <Text style={{ color: '#FFF', textAlign: 'center', fontWeight: '700' }}>{((end - start) / 1000).toFixed(1)}s selected (10s max)</Text>
    </View>
  );
}

export default function CreateStickerScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const params = useLocalSearchParams();
  const editingId = Array.isArray(params.stickerId) ? params.stickerId[0] : params.stickerId;

  const [loading, setLoading] = useState(Boolean(editingId));
  const [media, setMedia] = useState(null);
  const [original, setOriginal] = useState(null);
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [emoji, setEmoji] = useState('');
  const [color, setColor] = useState('#FFFFFF');
  const [outline, setOutline] = useState(true);
  const [textLayer, setTextLayer] = useState(TEXT_LAYER);
  const [emojiLayer, setEmojiLayer] = useState(EMOJI_LAYER);
  const [trim, setTrim] = useState([0, MAX_MS]);
  const [tool, setTool] = useState('text');
  const [boxW, setBoxW] = useState(0);
  const [job, setJob] = useState({ status: 'idle', progress: 0 });
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const savedRef = useRef(false);
  const jobRef = useRef(null);
  const baseline = useRef(null);
  const dirty = useRef(false);

  const isVideo = String(media?.type || '').startsWith('video');

  useEffect(() => {
    if (!editingId) return undefined;
    let active = true;
    listLocalStickers()
      .then((list) => {
        if (!active) return;
        const s = (list || []).find((item) => item.id === editingId);
        if (!s) throw new Error('This sticker is no longer on your device.');
        const e = s.editor || {};
        const duration = Number(s.duration || 0) * 1000;
        const from = Number(e.trimStartMs || 0);
        setMedia({ uri: s.uri || s.assetUrl, type: s.isAnimated ? 'video' : 'image', width: s.width || 1, height: s.height || 1, duration });
        setName(s.name || '');
        setText(e.text || '');
        setEmoji(e.emoji || '');
        setColor(e.textColor || '#FFFFFF');
        setOutline(e.outline !== false);
        setTextLayer(e.textLayer || { ...TEXT_LAYER, scale: SIZE_SCALE[e.textSize] || 1 });
        setEmojiLayer(e.emojiLayer || EMOJI_LAYER);
        setTrim([from, Number(e.trimEndMs) || Math.min(duration || MAX_MS, from + MAX_MS)]);
        setLoading(false);
      })
      .catch((err) => Alert.alert('Could not load sticker', err?.message, [{ text: 'OK', onPress: () => router.back() }]));
    return () => { active = false; };
  }, [editingId, router]);

  // Compress in the background as soon as a video is chosen.
  const startCompression = (asset) => {
    const task = { uri: asset.uri };
    jobRef.current = task;
    setJob({ status: 'working', progress: 0 });
    task.promise = Promise.resolve()
      .then(() => compressVideoForSticker(asset, { onProgress: (p) => { if (jobRef.current === task) setJob({ status: 'working', progress: Math.round(p) }); } }))
      .then((out) => {
        if (jobRef.current === task) setJob({ status: 'done', progress: 100 });
        return { ...asset, ...out, duration: asset.duration };
      })
      .catch((error) => {
        if (jobRef.current === task) setJob({ status: 'error', progress: 0 });
        return { error };
      });
    return task;
  };

  useEffect(() => {
    const id = setTimeout(() => {
      if (isVideo) startCompression(media);
      else { jobRef.current = null; setJob({ status: 'idle', progress: 0 }); }
    }, 0);
    return () => clearTimeout(id);
  }, [media?.uri]); // eslint-disable-line react-hooks/exhaustive-deps

  const snapshot = JSON.stringify([media?.uri, name, text, emoji, color, outline, textLayer, emojiLayer, trim]);
  useEffect(() => {
    if (loading) return;
    if (baseline.current === null) baseline.current = snapshot;
    dirty.current = snapshot !== baseline.current;
  }, [snapshot, loading]);

  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (savedRef.current || !(dirty.current || busyRef.current)) return;
    e.preventDefault();
    if (busyRef.current) return;
    Alert.alert('Discard sticker?', 'Your edits will be lost.', [
      { text: 'Keep editing', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => navigation.dispatch(e.data.action) },
    ]);
  }), [navigation]);

  const pick = async (kind) => {
    if (busyRef.current) return;
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: [kind], quality: 0.9, videoQuality: ImagePicker.UIImagePickerControllerQualityType.Medium,
      });
      const asset = !result.canceled && result.assets?.[0];
      if (!asset) return;
      setMedia(asset);
      setOriginal(asset);
      setTrim([0, Math.min(Number(asset.duration) || MAX_MS, MAX_MS)]);
    } catch (_e) {
      Alert.alert('Could not open your library', 'Allow photo and video access in Settings, then try again.');
    }
  };

  // Crop and rotate change the actual pixels, so what you see is what gets saved.
  const transform = async (apply) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const context = ImageManipulator.manipulate(media.uri);
      apply(context);
      const rendered = await context.renderAsync();
      const out = await rendered.saveAsync({ format: SaveFormat.PNG });
      setMedia({ ...media, ...out, fileSize: undefined, mimeType: 'image/png', fileName: 'sticker.png' });
    } catch (_e) {
      Alert.alert('Could not edit photo', 'Choose the photo again and retry.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const crop = (ratio) => transform((ctx) => {
    const width = Math.floor(Math.min(media.width, media.height * ratio));
    const height = Math.floor(Math.min(media.height, media.width / ratio));
    ctx.crop({ originX: Math.floor((media.width - width) / 2), originY: Math.floor((media.height - height) / 2), width, height });
  });

  const reset = () => {
    savedRef.current = false;
    setMedia(null); setOriginal(null); setName(''); setText(''); setEmoji('');
    setColor('#FFFFFF'); setOutline(true); setTextLayer(TEXT_LAYER); setEmojiLayer(EMOJI_LAYER);
    setTrim([0, MAX_MS]); setTool('text');
  };

  const save = async () => {
    if (!media || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let output = media;
      if (isVideo) {
        let task = jobRef.current;
        let result = await task.promise;
        if (result.error) { task = startCompression(media); result = await task.promise; }
        if (result.error) throw result.error;
        if (result.fileSize > MAX_STICKER_VIDEO_BYTES) throw new Error('This video is still too large. Choose a shorter one.');
        output = result;
      }
      await saveLocalSticker({
        media: output,
        name: name.trim() || 'My Sticker',
        existingId: editingId || undefined,
        editor: {
          text: isVideo ? '' : text.trim(),
          emoji: isVideo ? '' : emoji,
          textColor: color, outline, textSize: 'medium', textLayer, emojiLayer,
          trimStartMs: isVideo ? trim[0] : 0,
          trimEndMs: isVideo ? trim[1] : 0,
          targetMaxBytes: isVideo ? MAX_STICKER_VIDEO_BYTES : undefined,
        },
      });
      savedRef.current = true;
      Alert.alert(editingId ? 'Sticker updated' : 'Sticker saved', 'Saved on this device.',
        editingId
          ? [{ text: 'Done', onPress: () => router.back() }]
          : [{ text: 'Make another', onPress: reset }, { text: 'Open chat', onPress: () => router.back() }],
        { cancelable: false });
    } catch (error) {
      Alert.alert('Could not save sticker', error?.message || 'Please try again.');
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const styles = useThemeStyles((c, s, r) => ({
    canvas: { width: '100%', minHeight: 300, borderRadius: r['2xl'], backgroundColor: '#17191C', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
    close: { position: 'absolute', top: 10, left: 10, padding: 7, borderRadius: 20, backgroundColor: '#000000AA' },
    bar: { flexDirection: 'row', justifyContent: 'space-around', marginTop: s.sm },
    tool: { alignItems: 'center', paddingVertical: 8, paddingHorizontal: 14, borderRadius: 14 },
    toolOn: { backgroundColor: c.brandLight },
    label: { color: c.textPrimary, fontSize: 12, fontWeight: '700' },
    panel: { gap: s.sm, paddingVertical: s.md },
    row: { flexDirection: 'row', flexWrap: 'wrap', gap: s.sm, alignItems: 'center' },
    chip: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: r.full, borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.card },
    input: { borderWidth: 1, borderColor: c.borderDefault, backgroundColor: c.inputBackground, borderRadius: 12, padding: 12, color: c.textPrimary },
    save: { marginTop: s.md, padding: 15, borderRadius: r.full, backgroundColor: c.brand, alignItems: 'center' },
    saveText: { color: c.onBrand, fontWeight: '800', fontSize: 15 },
  }));

  const chip = (label, onPress, on) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected: !!on }} disabled={busy} onPress={onPress} style={[styles.chip, on && styles.toolOn]}>
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );

  if (loading) {
    return <ScreenShell title="Edit Sticker" showBack><ActivityIndicator color={colors.brand} /></ScreenShell>;
  }

  const ratio = media ? (media.width || 1) / (media.height || 1) : 1;
  const stageW = Math.min(boxW, boxW * ratio);
  const stageH = stageW / ratio;

  return (
    <ScreenShell title={editingId ? 'Edit Sticker' : 'Create Sticker'} showBack>
      <View style={styles.canvas} onLayout={(e) => setBoxW(e.nativeEvent.layout.width)}>
        {!media ? (
          <View style={{ alignItems: 'center', gap: 14 }}>
            <Ionicons name="happy-outline" size={52} color="#FFF" />
            <Text style={{ color: '#FFF', fontWeight: '800', fontSize: 17 }}>Start your sticker</Text>
            <View style={styles.row}>{chip('Choose photo', () => pick('images'))}{chip('Choose video', () => pick('videos'))}</View>
          </View>
        ) : isVideo ? (
          <Trimmer key={media.uri} uri={media.uri} duration={Math.max(Number(media.duration) || MAX_MS, MIN_MS)} start={trim[0]} end={trim[1]} onChange={(a, b) => setTrim([a, b])} colors={colors} />
        ) : stageW > 0 && (
          <View style={{ width: stageW, height: stageH, overflow: 'hidden' }}>
            <Image source={{ uri: media.uri }} style={{ width: stageW, height: stageH }} />
            {!!text.trim() && (
              <Layer value={textLayer} onChange={setTextLayer} onSelect={() => setTool('text')} width={stageW} height={stageH}>
                <Caption text={text.trim()} color={color} outline={outline} size={stageW * 0.095} maxWidth={stageW * 0.9} />
              </Layer>
            )}
            {!!emoji && (
              <Layer value={emojiLayer} onChange={setEmojiLayer} onSelect={() => setTool('emoji')} width={stageW} height={stageH}>
                <Text style={{ fontSize: stageW * 0.16 }}>{emoji}</Text>
              </Layer>
            )}
          </View>
        )}
        {media && !editingId && (
          <Pressable accessibilityRole="button" accessibilityLabel="Remove media" disabled={busy} style={styles.close} onPress={() => { setMedia(null); setOriginal(null); }}>
            <Ionicons name="close" size={20} color="#FFF" />
          </Pressable>
        )}
      </View>

      {media && !isVideo && (
        <>
          <View style={styles.bar}>
            {[['text', 'Text', 'text'], ['emoji', 'Emoji', 'happy'], ['crop', 'Crop', 'crop']].map(([key, label, icon]) => (
              <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: tool === key }} onPress={() => setTool(key)} style={[styles.tool, tool === key && styles.toolOn]}>
                <Ionicons name={`${icon}-outline`} size={22} color={colors.brand} />
                <Text style={styles.label}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <View style={styles.panel}>
            {tool === 'text' && (
              <>
                <TextInput value={text} onChangeText={setText} maxLength={40} placeholder="Type a caption, then drag or pinch it" placeholderTextColor={colors.textSecondary} style={styles.input} />
                <View style={styles.row}>
                  {COLORS.map((value) => (
                    <Pressable key={value} accessibilityLabel={`Text colour ${value}`} onPress={() => setColor(value)} style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: value, borderWidth: color === value ? 4 : 1, borderColor: color === value ? colors.brand : colors.borderDefault }} />
                  ))}
                </View>
                <View style={styles.row}>
                  {chip('Smaller', () => setTextLayer((l) => ({ ...l, scale: clamp(l.scale - 0.15, 0.4, 3) })))}
                  {chip('Bigger', () => setTextLayer((l) => ({ ...l, scale: clamp(l.scale + 0.15, 0.4, 3) })))}
                  {chip('Outline', () => setOutline(!outline), outline)}
                  {chip('Re-centre', () => setTextLayer(TEXT_LAYER))}
                </View>
              </>
            )}
            {tool === 'emoji' && (
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {EMOJIS.map((item) => (
                  <Pressable key={item} accessibilityLabel={`Emoji ${item}`} onPress={() => setEmoji(emoji === item ? '' : item)} style={[styles.tool, emoji === item && styles.toolOn]}>
                    <Text style={{ fontSize: 28 }}>{item}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            )}
            {tool === 'crop' && (
              <View style={styles.row}>
                {CROPS.map(([label, value]) => chip(label, () => crop(value)))}
                {chip('Rotate', () => transform((ctx) => ctx.rotate(90)))}
                {original && original.uri !== media.uri && chip('Undo all', () => setMedia(original))}
              </View>
            )}
          </View>
        </>
      )}

      {media && (
        <>
          {!editingId && <View style={[styles.row, { marginVertical: 8 }]}>{chip('Change photo', () => pick('images'))}{chip('Change video', () => pick('videos'))}</View>}
          {isVideo && (
            <Text style={[styles.label, { marginBottom: 8 }]}>
              {job.status === 'working' ? `Optimising video… ${job.progress}%` : job.status === 'error' ? 'Optimising failed. Saving will try again.' : 'Video ready'}
            </Text>
          )}
          <TextInput value={name} onChangeText={setName} maxLength={80} placeholder="Sticker name, e.g. Exam Panic" placeholderTextColor={colors.textSecondary} style={styles.input} />
          <Pressable accessibilityRole="button" disabled={busy} onPress={save} style={[styles.save, busy && { opacity: 0.6 }]}>
            {busy ? <ActivityIndicator color={colors.onBrand} /> : <Text style={styles.saveText}>{editingId ? 'Save changes' : 'Save sticker'}</Text>}
          </Pressable>
        </>
      )}
    </ScreenShell>
  );
}

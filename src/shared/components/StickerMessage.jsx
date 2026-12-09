/* expo-video exposes a deliberately mutable player for seeking and playback control. */
/* eslint-disable react-hooks/immutability */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, Pressable, Text, View } from 'react-native';
import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useAuth } from '../../../context/AuthContext';
import { favoriteSticker, fetchFavoriteStickers } from '../services/stickers';
import { cacheReceivedSticker, saveLocalSticker } from '../services/localStickers';
import { useTheme } from '../theme/ThemeContext';

export default function StickerMessage({ message, isMine, onLongPress, onDelete }) {
  const { colors } = useTheme();
  const { user } = useAuth();
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [actionsOpen, setActionsOpen] = useState(false);
  const [favorite, setFavorite] = useState(false);
  const [updatingFavorite, setUpdatingFavorite] = useState(false);
  const [savingSticker, setSavingSticker] = useState(false);
  const favoriteSyncVersionRef = useRef(0);
  const sticker = useMemo(() => message?.sticker || {}, [message?.sticker]);
  const editor = sticker.editor || {};
  const [cachedUri, setCachedUri] = useState('');
  const uri = cachedUri || sticker.assetUrl || sticker.thumbnailUrl;
  const isAnimated = sticker.type === 'animated';
  const mine = Boolean((user?.uid || user?.id) && message?.senderId === (user?.uid || user?.id));
  const player = useVideoPlayer(isAnimated && uri ? { uri } : null, (videoPlayer) => {
    videoPlayer.loop = true;
    videoPlayer.muted = true;
    if (isAnimated && uri) videoPlayer.play();
  });
  const { status, error } = useEvent(player, 'statusChange', { status: player.status });

  useEffect(() => {
    if (!isAnimated || !player) return undefined;
    const startMs = Number(editor.trimStartMs || 0);
    const endMs = Number(editor.trimEndMs || 0);
    if (endMs <= startMs) return undefined;
    player.currentTime = startMs / 1000;
    const interval = setInterval(() => {
      if (player.currentTime >= endMs / 1000 || player.currentTime < startMs / 1000) player.currentTime = startMs / 1000;
    }, 150);
    return () => clearInterval(interval);
  }, [editor.trimEndMs, editor.trimStartMs, isAnimated, player]);

  useEffect(() => {
    if (!actionsOpen || !sticker.id) return undefined;
    let cancelled = false;
    const requestVersion = ++favoriteSyncVersionRef.current;
    fetchFavoriteStickers()
      .then((items) => {
        if (!cancelled && favoriteSyncVersionRef.current === requestVersion) {
          setFavorite((items || []).some((item) => item.id === sticker.id));
        }
      })
      .catch((loadError) => {
        console.error('[StickerMessage] Failed to load favorite stickers:', loadError);
      });
    return () => { cancelled = true; };
  }, [actionsOpen, sticker.id]);

  useEffect(() => {
    let active = true;
    // Download once, verify its content hash, then render from the LRU cache
    // on subsequent opens. Saved stickers live in a different directory.
    cacheReceivedSticker(sticker)
      .then((cached) => { if (active && cached?.uri) setCachedUri(cached.uri); })
      .catch((error) => console.warn('[StickerMessage] Could not cache sticker:', error));
    return () => { active = false; };
  }, [sticker]);

  const toggleFavorite = async () => {
    if (!sticker.id || updatingFavorite) return;
    const next = !favorite;
    favoriteSyncVersionRef.current += 1;
    setFavorite(next);
    setUpdatingFavorite(true);
    try {
      await favoriteSticker(sticker.id, next);
    } catch (favoriteError) {
      console.error('[StickerMessage] Failed to update favorite:', favoriteError);
      setFavorite(!next);
      Alert.alert('Favorite not saved', favoriteError?.message || 'Could not update favorite. Please try again.');
    } finally {
      setUpdatingFavorite(false);
    }
  };
  const saveSticker = async () => {
    if (savingSticker) return;
    setSavingSticker(true);
    try {
      const source = cachedUri || sticker.assetUrl;
      if (!source?.startsWith('file:')) throw new Error('Sticker is still downloading. Try again in a moment.');
      const saved = await saveLocalSticker({ media: { uri: source, mimeType: sticker.mimeType || 'image/webp', width: sticker.width, height: sticker.height }, name: sticker.name, editor });
      Alert.alert(saved.alreadySaved ? 'Already saved' : 'Sticker saved', saved.alreadySaved ? 'This sticker is already in your personal collection.' : 'It is now in your personal sticker collection.');
      setActionsOpen(false);
    } catch (error) { Alert.alert('Could not save sticker', error?.message || 'Please try again.'); } finally { setSavingSticker(false); }
  };

  if (!uri) return <Text style={{ color: colors.textSecondary }}>Sticker unavailable</Text>;
  return <>
    <Pressable onPress={() => setActionsOpen(true)} onLongPress={onLongPress} style={{ alignItems: isMine ? 'flex-end' : 'flex-start', marginBottom: 10 }} accessibilityRole="button" accessibilityLabel="Open sticker actions">
    <View style={{ width: 150, height: 150, alignItems: 'center', justifyContent: 'center' }}>
      {isAnimated
        ? error || status === 'error'
          ? <Text style={{ color: colors.textSecondary }}>Video unavailable</Text>
          : <VideoView
              player={player}
              style={{ width: 150, height: 150 }}
              contentFit="contain"
              nativeControls={false}
              onFirstFrameRender={() => setLoading(false)}
            />
        : <Image source={{ uri }} style={{ width: 150, height: 150 }} resizeMode="contain" onLoad={() => setLoading(false)} onError={() => setLoading(false)} />}
      {!isAnimated && editor.emoji ? (
        <Text style={{ position: 'absolute', top: 8, right: 8, fontSize: 30 }}>{editor.emoji}</Text>
      ) : null}
      {!isAnimated && editor.text ? (
        <Text
          numberOfLines={2}
          style={{
            position: 'absolute', bottom: 9, left: 8, right: 8,
            color: editor.textColor || '#FFFFFF', fontWeight: '900', textAlign: 'center',
            fontSize: editor.textSize === 'large' ? 20 : editor.textSize === 'small' ? 12 : 16,
            textShadowColor: editor.outline === false ? 'transparent' : '#000000',
            textShadowOffset: { width: 1, height: 1 }, textShadowRadius: editor.outline === false ? 0 : 2,
          }}
        >
          {editor.text}
        </Text>
      ) : null}
      {loading && status !== 'error' && !error && <ActivityIndicator color={colors.brand} style={{ position: 'absolute' }} />}
    </View>
    </Pressable>
    <Modal visible={actionsOpen} transparent animationType="fade" onRequestClose={() => setActionsOpen(false)}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.52)' }}>
        <Pressable style={{ flex: 1 }} onPress={() => setActionsOpen(false)} accessibilityLabel="Close sticker actions" />
        <View style={{ backgroundColor: colors.bottomSheetBackground, borderTopLeftRadius: 28, borderTopRightRadius: 28, padding: 20, gap: 6 }}>
          <View style={{ alignSelf: 'center', width: 38, height: 4, borderRadius: 2, backgroundColor: colors.surfaceSecondary, marginBottom: 8 }} />
          <View style={{ alignItems: 'center', marginBottom: 10 }}>
            {uri ? <Image source={{ uri }} style={{ width: 104, height: 104 }} resizeMode="contain" /> : null}
            <Text style={{ color: colors.textPrimary, fontWeight: '800', marginTop: 6 }}>{sticker.name || 'Sticker'}</Text>
          </View>
          {!sticker.contentHash ? <StickerAction icon={favorite ? 'heart-dislike-outline' : 'heart-outline'} label={favorite ? 'Remove from favorites' : 'Add to favorites'} color={colors.textPrimary} disabled={updatingFavorite} onPress={toggleFavorite} /> : null}
          <StickerAction icon="download-outline" label={savingSticker ? 'Saving sticker…' : 'Save to my stickers'} color={colors.textPrimary} disabled={savingSticker} onPress={saveSticker} />
          {mine && onDelete ? <StickerAction icon="trash-outline" label="Delete from chat" color={colors.error} onPress={() => { setActionsOpen(false); onDelete(message); }} /> : null}
          {mine ? <StickerAction icon="create-outline" label="Edit sticker" color={colors.textPrimary} onPress={() => { setActionsOpen(false); router.navigate({ pathname: '/stickers/create', params: { stickerId: sticker.id } }); }} /> : null}
          <StickerAction icon="close-outline" label="Cancel" color={colors.textSecondary} onPress={() => setActionsOpen(false)} />
        </View>
      </View>
    </Modal>
  </>;
}

function StickerAction({ icon, label, color, disabled, onPress }) {
  return <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 14, opacity: pressed || disabled ? 0.6 : 1 })} accessibilityRole="button">
    <Ionicons name={icon} size={21} color={color} />
    <Text style={{ color, fontSize: 16, fontWeight: '700' }}>{label}</Text>
  </Pressable>;
}

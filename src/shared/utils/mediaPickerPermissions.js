import { Platform } from 'react-native';
import * as ImagePicker from 'expo-image-picker';

export async function requestMediaLibraryPermissionIfNeeded() {
  if (Platform.OS === 'android') return true;

  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  return permission.granted;
}
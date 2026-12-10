// Usage: node upgrade-profile.js path/to/your/ProfileScreen.js
const fs = require('fs');
const file = process.argv[2];
if (!file) throw new Error('Pass the path to your profile screen.');
const original = fs.readFileSync(file, 'utf8');
let code = original.replace(/\r\n/g, '\n');

const find = (text, from = 0) => {
  const i = code.indexOf(text, from);
  if (i < 0) throw new Error('Nothing changed. Could not find: ' + text);
  return i;
};
const swap = (a, b) => { const i = find(a); code = code.slice(0, i) + b + code.slice(i + a.length); };
// Replaces from `start` up to, but not including, `end`.
const between = (start, end, text) => { const i = find(start); code = code.slice(0, i) + text + code.slice(find(end, i)); };

// 1. Header, chips, bio and completion show SAVED data, not half-typed edits.
swap('const source = form.displayName || form.username ||', 'const source = initialForm.displayName || initialForm.username ||');
swap('[form.displayName, form.username, user?.email]', '[initialForm.displayName, initialForm.username, user?.email]');
swap('const completion = useMemo(() => {', 'const completion = useMemo(() => {\n    const form = initialForm;');
swap('[form, profilePhoto, profileCover]', '[initialForm, profilePhoto, profileCover]');
between('const infoChips = [', 'const setField', `const infoChips = [
    initialForm.school && { icon: 'school-outline', text: initialForm.school },
    initialForm.department && { icon: 'library-outline', text: initialForm.department },
    initialForm.level && { icon: 'ribbon-outline', text: initialForm.level },
    initialForm.location && { icon: 'location-outline', text: initialForm.location },
  ].filter(Boolean);

  `);
swap("{form.displayName || 'Student profile'}", "{initialForm.displayName || 'Student profile'}");
swap('{form.bio.trim() ? (', '{initialForm.bio.trim() ? (');
swap('<Text style={styles.bioText}>{form.bio.trim()}</Text>', '<Text style={styles.bioText}>{initialForm.bio.trim()}</Text>');

// 2. Save errors were hidden behind the sheet.
swap('{fields.map((field, idx) => {', `{status?.type === 'error' ? (
        <View style={[styles.toast, styles.toastError]} accessibilityRole="alert">
          <Text style={[styles.toastText, styles.toastTextError]}>{status.text}</Text>
        </View>
      ) : null}
      {fields.map((field, idx) => {`);

// 3. Closing one field editor no longer throws away every other unsaved edit.
swap('onClose={() => closeSheet()}', 'onClose={() => (sheet === SHEET.EDIT_FIELD ? backToEditProfile() : closeSheet())}');

// 4. Upload total includes groups; username lookup field is saved; rank icon.
swap('const totalUploads = stats.listings;', 'const totalUploads = stats.listings + stats.groups;');
swap('displayName: trimmedName,', 'displayName: trimmedName,\n        usernameLower: trimmedUsername.toLowerCase(),');
swap('<Ionicons name="flame-outline" size={12} color={colors.orange} />', '<Ionicons name="trophy-outline" size={12} color={colors.orange} />');
swap('>Posted Feed</Text>', '>Posts</Text>');

// 5. One grouped menu replaces the hidden three-dot sheet.
between('<View style={styles.topBar}>', '{/* IDENTITY HEADER */}', '');
between('const renderMoreSheet', 'const renderAppearanceSheet', '');
swap('{sheet === SHEET.MORE && renderMoreSheet()}', '');
swap('const activeMeta = ', `const open = (key) => () => setSheet(key);
  const visit = (path) => () => router.navigate(path);
  const menuGroups = [
    ['Account', [
      ['create-outline', 'Edit profile', open(SHEET.EDIT_PROFILE)],
      ['star-outline', 'My plan', open(SHEET.PLAN), premiumActive ? 'Premium' : 'Standard'],
    ]],
    ['Activity', [
      ['flash-outline', 'My progress', open(SHEET.PROGRESS)],
      ['cloud-upload-outline', 'My uploads', open(SHEET.UPLOADS), statsLoading ? '' : String(totalUploads)],
    ]],
    ['Preferences', [
      ['notifications-outline', 'Notifications', visit('/notifications')],
      [isDark ? 'moon-outline' : 'sunny-outline', 'Appearance', open(SHEET.APPEARANCE)],
      ['download-outline', 'Media downloads', open(SHEET.MEDIA)],
    ]],
    ['Support', [
      ['help-circle-outline', 'Help and support', visit('/support')],
      ['person-add-outline', 'Invite a friend', shareProfile],
    ]],
    isAdmin && ['Admin', [
      ['shield-checkmark-outline', 'Admin panel', visit('/adminpanel')],
      ['headset-outline', 'Support center', visit('/adminpanel/support-center')],
    ]],
    ['Sign out and deletion', [
      ['log-out-outline', 'Sign out', confirmSignOut],
      ['person-remove-outline', 'Delete account', visit('/profile/danger'), '', true],
    ]],
  ].filter(Boolean);

  const activeMeta = `);
between('<DailyStreakBanner', '<Footer', `{menuGroups.map(([title, rows]) => (
              <View key={title}>
                <Text style={styles.groupLabel}>{title}</Text>
                <View style={styles.groupCard}>
                  {rows.map(([icon, label, onPress, value, danger], index) => (
                    <Pressable
                      key={label}
                      onPress={onPress}
                      accessibilityRole="button"
                      accessibilityLabel={label}
                      style={({ pressed }) => [styles.listRow, index < rows.length - 1 && styles.rowDivider, pressed && styles.rowPressed]}
                    >
                      <View style={[styles.rowIconSm, danger && styles.rowIconDanger]}>
                        <Ionicons name={icon} size={17} color={danger ? colors.red : colors.brand} />
                      </View>
                      <Text style={[styles.rowTitle, { flex: 1 }, danger && { color: colors.red }]}>{label}</Text>
                      {value ? <Text style={styles.rowTrailingText}>{value}</Text> : null}
                      <Ionicons name="chevron-forward" size={16} color={colors.greyLight} />
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}

            `);
swap("import DailyStreakBanner from '../../src/shared/components/DailyStreakBanner';\n", '');

fs.writeFileSync(file + '.backup', original);
fs.writeFileSync(file, code);
console.log('Updated ' + file + ' (backup: ' + file + '.backup)');

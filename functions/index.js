const { randomBytes } = require("node:crypto");
const admin = require("firebase-admin");
const { setGlobalOptions } = require("firebase-functions/v2");
const { HttpsError, onCall } = require("firebase-functions/v2/https");

admin.initializeApp();
setGlobalOptions({ region: "asia-northeast3", maxInstances: 10 });

const db = admin.firestore();
const { FieldValue, Timestamp } = admin.firestore;
const APP_MODES = new Set(["misu", "milli", "mates"]);
const GROUP_APP_MODES = new Set(["milli", "mates"]);
const MAX_GROUP_MEMBERS = 20;

function requireUid(request) {
  const uid = request.auth?.uid;
  if (!uid) throw new HttpsError("unauthenticated", "로그인이 필요해요.");
  return uid;
}

function cleanName(value) {
  if (typeof value !== "string") return "나";
  const name = value.trim().slice(0, 24);
  return name || "나";
}

function cleanAppMode(value) {
  const appMode = value === undefined ? "misu" : value;
  if (typeof appMode !== "string" || !APP_MODES.has(appMode)) {
    throw new HttpsError("invalid-argument", "앱 종류를 확인해주세요.");
  }
  return appMode;
}

function getAppProfile(data, appMode) {
  if (appMode === "misu") return data || {};
  return data?.pairings?.[appMode] || {};
}

function appProfileFields(appMode, fields) {
  return appMode === "misu" ? fields : { pairings: { [appMode]: fields } };
}

function getGroupIds(appProfile) {
  const ids = [
    ...(Array.isArray(appProfile.coupleIds) ? appProfile.coupleIds : []),
    ...(typeof appProfile.coupleId === "string" ? [appProfile.coupleId] : [])
  ];
  return [...new Set(ids.filter((coupleId) => typeof coupleId === "string"))];
}

function validateOffer(data) {
  const dateKey = typeof data?.dateKey === "string" ? data.dateKey : "";
  const dateTime = typeof data?.dateTime === "string" ? data.dateTime : "";
  const time = typeof data?.time === "string" ? data.time : "";
  const place = typeof data?.place === "string" ? data.place.trim() : "";
  const invalidNote = data?.note !== undefined && typeof data.note !== "string";
  const note = typeof data?.note === "string" ? data.note.trim() : "";
  const parsedDate = new Date(`${dateKey}T00:00:00.000Z`);
  const timestamp = Date.parse(dateTime);
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey) ||
      !Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== dateKey ||
      !Number.isFinite(timestamp) ||
      !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(time) ||
      !place || place.length > 180 || invalidNote || note.length > 500 || timestamp <= Date.now()) {
    throw new HttpsError("invalid-argument", "날짜, 시간, 장소와 메모를 확인해주세요.");
  }
  return { dateKey, dateTime, time, place, note };
}

async function getPairContext(uid, appMode, requestedCoupleId) {
  const profileRef = db.collection("users").doc(uid);
  const profile = await profileRef.get();
  const appProfile = getAppProfile(profile.data(), appMode);
  const coupleId = appMode === "mates" && typeof requestedCoupleId === "string"
    ? requestedCoupleId
    : appProfile.coupleId;
  if (!coupleId) throw new HttpsError("failed-precondition", "먼저 상대와 연결해주세요.");
  if (appMode === "mates" && !getGroupIds(appProfile).includes(coupleId)) {
    throw new HttpsError("failed-precondition", "이 메이츠 그룹에 참여하고 있지 않아요.");
  }
  const coupleRef = db.collection("couples").doc(coupleId);
  const couple = await coupleRef.get();
  const members = couple.data()?.members || [];
  const validMemberCount = GROUP_APP_MODES.has(appMode)
    ? members.length >= 2 && members.length <= MAX_GROUP_MEMBERS
    : members.length === 2;
  if (!couple.exists || (couple.data()?.appMode || "misu") !== appMode ||
      !validMemberCount || !members.includes(uid)) {
    throw new HttpsError("failed-precondition", "멤버가 연결된 뒤 사용할 수 있어요.");
  }
  return {
    profileRef,
    profile: appProfile,
    coupleRef,
    memberUids: members.filter((memberUid) => memberUid !== uid)
  };
}

async function sendProposalNotification(uid, title, offer, appMode, coupleId) {
  const userRef = db.collection("users").doc(uid);
  const user = await userRef.get();
  const token = user.data()?.fcmToken;
  if (!token) return false;
  try {
    await admin.messaging().send({
      token,
      data: {
        title,
        appMode,
        coupleId,
        notificationType: "proposal",
        body: `${offer.dateKey} ${offer.time} · ${offer.place}${offer.note ? ` · 메모: ${offer.note}` : ""}`,
        url: `/apps/${appMode}/?group=${encodeURIComponent(coupleId)}#calendar`
      }
    });
    return true;
  } catch (error) {
    if (error.code === "messaging/registration-token-not-registered" ||
        error.code === "messaging/invalid-registration-token") {
      await userRef.set({ fcmToken: FieldValue.delete() }, { merge: true });
    }
    console.error("Meeting proposal push notification failed.", error);
    return false;
  }
}

exports.createPairInvite = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const name = cleanName(request.data?.displayName);
  const isGroupMode = GROUP_APP_MODES.has(appMode);
  const createNewGroup = appMode === "mates" && request.data?.newGroup === true;
  const userRef = db.collection("users").doc(uid);
  const profile = await userRef.get();
  const existingProfile = getAppProfile(profile.data(), appMode);
  const existingGroupIds = appMode === "mates" ? getGroupIds(existingProfile) : [];
  const requestedCoupleId = appMode === "mates" && !createNewGroup &&
      typeof request.data?.coupleId === "string"
    ? request.data.coupleId
    : null;
  const existingCoupleId = appMode === "mates"
    ? requestedCoupleId || (!createNewGroup ? existingGroupIds[0] : null)
    : existingProfile.coupleId || null;
  const coupleRef = existingCoupleId
    ? db.collection("couples").doc(existingCoupleId)
    : db.collection("couples").doc();
  const inviteCode = randomBytes(6).toString("hex").toUpperCase();
  const inviteRef = db.collection("invites").doc(inviteCode);
  const expiresAt = Timestamp.fromMillis(Date.now() + 24 * 60 * 60 * 1000);
  let updatedGroupIds = [];

  await db.runTransaction(async (transaction) => {
    const [currentProfile, invite] = await Promise.all([
      transaction.get(userRef),
      transaction.get(inviteRef)
    ]);
    if (invite.exists) throw new HttpsError("already-exists", "초대 코드를 다시 만들어주세요.");

    const currentAppProfile = getAppProfile(currentProfile.data(), appMode);
    const currentCoupleId = currentAppProfile.coupleId || null;
    const currentGroupIds = appMode === "mates" ? getGroupIds(currentAppProfile) : [];
    if (appMode === "misu" && currentCoupleId && currentCoupleId !== coupleRef.id) {
      throw new HttpsError("failed-precondition", "이미 다른 상대와 연결되어 있어요.");
    }
    if (appMode === "milli" && currentCoupleId && currentCoupleId !== coupleRef.id) {
      throw new HttpsError("failed-precondition", "이미 다른 가족 공간에 연결되어 있어요.");
    }
    if (appMode === "mates" && existingCoupleId && !currentGroupIds.includes(coupleRef.id)) {
      throw new HttpsError("failed-precondition", "이 메이츠 그룹에 참여하고 있지 않아요.");
    }

    if (existingCoupleId) {
      const couple = await transaction.get(coupleRef);
      const members = couple.data()?.members || [];
      if (!couple.exists || (couple.data()?.appMode || "misu") !== appMode || !members.includes(uid)) {
        throw new HttpsError("failed-precondition", "기존 그룹 정보를 확인할 수 없어요.");
      }
      const maximumMembers = isGroupMode ? MAX_GROUP_MEMBERS : 2;
      if (members.length >= maximumMembers) {
        throw new HttpsError("failed-precondition", `그룹은 최대 ${maximumMembers}명까지 참여할 수 있어요.`);
      }
      const currentNames = couple.data()?.memberNames || [];
      const memberNames = members.map((_, index) => currentNames[index] || "멤버");
      memberNames[members.indexOf(uid)] = name;
      transaction.update(coupleRef, { memberNames, updatedAt: FieldValue.serverTimestamp() });
    } else {
      transaction.create(coupleRef, {
        appMode,
        members: [uid],
        memberNames: [name],
        meeting: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp()
      });
    }

    updatedGroupIds = appMode === "mates"
      ? [...new Set([...currentGroupIds, coupleRef.id])]
      : [];
    transaction.create(inviteRef, {
      appMode,
      coupleId: coupleRef.id,
      createdBy: uid,
      reusable: isGroupMode,
      expiresAt,
      createdAt: FieldValue.serverTimestamp()
    });
    transaction.set(userRef, appProfileFields(appMode, {
      coupleId: coupleRef.id,
      ...(appMode === "mates" ? { coupleIds: updatedGroupIds } : {}),
      displayName: name
    }), { merge: true });
  });

  return {
    coupleId: coupleRef.id,
    code: inviteCode,
    ...(appMode === "mates" ? { coupleIds: updatedGroupIds } : {})
  };
});

exports.joinPair = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const code = typeof request.data?.code === "string" ? request.data.code.trim().toUpperCase() : "";
  if (!/^[A-F0-9]{12}$/.test(code)) {
    throw new HttpsError("invalid-argument", "초대 코드를 확인해주세요.");
  }
  const name = cleanName(request.data?.displayName);
  const userRef = db.collection("users").doc(uid);
  const inviteRef = db.collection("invites").doc(code);
  const inviteSnapshot = await inviteRef.get();
  if (!inviteSnapshot.exists) throw new HttpsError("not-found", "초대 코드를 찾지 못했어요.");
  const coupleRef = db.collection("couples").doc(inviteSnapshot.data().coupleId);
  let updatedGroupIds = [];

  await db.runTransaction(async (transaction) => {
    const [profile, invite, couple] = await Promise.all([
      transaction.get(userRef),
      transaction.get(inviteRef),
      transaction.get(coupleRef)
    ]);
    const appProfile = getAppProfile(profile.data(), appMode);
    const reusableGroupInvite = GROUP_APP_MODES.has(appMode) && invite.data()?.reusable === true;
    if (!invite.exists || invite.data().expiresAt.toMillis() <= Date.now() ||
        (!reusableGroupInvite && invite.data().usedAt)) {
      throw new HttpsError("failed-precondition", "초대 코드가 만료되었거나 이미 사용됐어요.");
    }
    if ((invite.data().appMode || "misu") !== appMode) {
      throw new HttpsError("failed-precondition", "이 초대 코드는 다른 앱에서 만든 코드예요.");
    }
    if (!couple.exists) throw new HttpsError("not-found", "초대 공간을 찾지 못했어요.");
    if ((couple.data().appMode || "misu") !== appMode) {
      throw new HttpsError("failed-precondition", "초대 공간의 앱 종류가 일치하지 않아요.");
    }

    const members = couple.data().members || [];
    if (members.includes(uid)) {
      throw new HttpsError("already-exists", "이미 이 그룹에 참여하고 있어요.");
    }
    if (appMode === "misu" && (members.length !== 1 || appProfile.coupleId)) {
      throw new HttpsError("failed-precondition", "이 초대 코드는 더 이상 사용할 수 없어요.");
    }
    if (appMode === "milli" && appProfile.coupleId) {
      throw new HttpsError("failed-precondition", "이미 다른 가족 공간에 연결되어 있어요.");
    }
    const maximumMembers = GROUP_APP_MODES.has(appMode) ? MAX_GROUP_MEMBERS : 2;
    if (members.length >= maximumMembers) {
      throw new HttpsError("resource-exhausted", `그룹은 최대 ${maximumMembers}명까지 참여할 수 있어요.`);
    }

    updatedGroupIds = appMode === "mates"
      ? [...new Set([...getGroupIds(appProfile), coupleRef.id])]
      : [];
    const memberNames = members.map((_, index) => couple.data().memberNames?.[index] || "멤버");
    transaction.update(coupleRef, {
      members: [...members, uid],
      memberNames: [...memberNames, name],
      updatedAt: FieldValue.serverTimestamp()
    });
    if (!reusableGroupInvite) {
      transaction.update(inviteRef, { usedAt: FieldValue.serverTimestamp(), usedBy: uid });
    }
    transaction.set(userRef, appProfileFields(appMode, {
      coupleId: coupleRef.id,
      ...(appMode === "mates" ? { coupleIds: updatedGroupIds } : {}),
      displayName: name
    }), { merge: true });
  });

  return {
    coupleId: coupleRef.id,
    ...(appMode === "mates" ? { coupleIds: updatedGroupIds } : {})
  };
});

exports.migrateLegacyMeetings = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const entries = request.data?.meetings;
  if (!Array.isArray(entries) || entries.length > 100) {
    throw new HttpsError("invalid-argument", "기존 약속 목록을 확인해주세요.");
  }
  const { coupleRef } = await getPairContext(uid, appMode, request.data?.coupleId);
  const meetingsByDate = new Map();
  for (const entry of entries) {
    const dateKey = typeof entry?.dateKey === "string" ? entry.dateKey : "";
    const dateTime = typeof entry?.dateTime === "string" ? entry.dateTime : "";
    const place = typeof entry?.place === "string" ? entry.place.trim() : "";
    const invalidNote = entry?.note !== undefined && typeof entry.note !== "string";
    const note = typeof entry?.note === "string" ? entry.note.trim() : "";
    const date = new Date(`${dateKey}T00:00:00.000Z`);
    if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(dateKey) ||
        !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== dateKey ||
        !Number.isFinite(Date.parse(dateTime)) || !place || place.length > 180 ||
        invalidNote || note.length > 500) {
      throw new HttpsError("invalid-argument", "기존 약속 정보를 확인해주세요.");
    }
    meetingsByDate.set(dateKey, { dateKey, dateTime, place, note });
  }

  const refs = [...meetingsByDate.values()].map(({ dateKey }) =>
    coupleRef.collection("meetings").doc(dateKey));
  let imported = 0;
  await db.runTransaction(async (transaction) => {
    const snapshots = [];
    for (const ref of refs) snapshots.push(await transaction.get(ref));
    const entriesToImport = [...meetingsByDate.values()]
      .filter((_, index) => !snapshots[index].exists);
    for (const entry of entriesToImport) {
      transaction.create(coupleRef.collection("meetings").doc(entry.dateKey), {
        dateTime: entry.dateTime,
        place: entry.place,
        ...(entry.note ? { note: entry.note } : {}),
        updatedAt: FieldValue.serverTimestamp()
      });
    }
    imported = entriesToImport.length;
  });
  return { imported };
});

exports.proposeMeeting = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const offer = validateOffer(request.data);
  const { coupleRef, memberUids, profile } = await getPairContext(uid, appMode, request.data?.coupleId);
  const name = cleanName(profile.displayName);
  const proposalRef = coupleRef.collection("proposals").doc("current");

  await db.runTransaction(async (transaction) => {
    const current = await transaction.get(proposalRef);
    if (current.data()?.status === "pending") {
      throw new HttpsError("failed-precondition", "이미 답변을 기다리는 약속 제안이 있어요.");
    }
    transaction.set(proposalRef, {
      status: "pending",
      kind: "proposal",
      currentOffer: { ...offer, fromUid: uid, fromName: name },
      currentFromUid: uid,
      currentFromName: name,
      currentToUid: memberUids[0],
      currentToUids: memberUids,
      currentToName: GROUP_APP_MODES.has(appMode) ? "그룹 멤버" : "상대",
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp()
    });
  });

  const deliveries = await Promise.all(memberUids.map((memberUid) =>
    sendProposalNotification(memberUid, `${name}님의 제안이에요!`, offer, appMode, coupleRef.id)));
  return { delivered: deliveries.some(Boolean) };
});

exports.respondToMeetingProposal = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const action = request.data?.action;
  if (request.data?.proposalId !== "current" || !["accept", "adjust"].includes(action)) {
    throw new HttpsError("invalid-argument", "제안 응답을 확인해주세요.");
  }
  const adjustedOffer = action === "adjust" ? validateOffer(request.data) : null;
  const { coupleRef, memberUids, profile } = await getPairContext(uid, appMode, request.data?.coupleId);
  const name = cleanName(profile.displayName);
  const proposalRef = coupleRef.collection("proposals").doc("current");
  let notificationTargets = [];
  let notificationTitle = "";
  let notificationOffer = null;

  await db.runTransaction(async (transaction) => {
    const proposal = await transaction.get(proposalRef);
    const data = proposal.data();
    const targetUids = Array.isArray(data?.currentToUids)
      ? data.currentToUids
      : [data?.currentToUid];
    if (!proposal.exists || data.status !== "pending" || !targetUids.includes(uid)) {
      throw new HttpsError("failed-precondition", "이 제안에는 더 이상 응답할 수 없어요.");
    }
    notificationOffer = adjustedOffer || data.currentOffer;

    if (action === "accept") {
      const meetingRef = coupleRef.collection("meetings").doc(data.currentOffer.dateKey);
      transaction.set(meetingRef, {
        dateTime: data.currentOffer.dateTime,
        place: data.currentOffer.place,
        ...(data.currentOffer.note ? { note: data.currentOffer.note } : {}),
        updatedAt: FieldValue.serverTimestamp()
      });
      transaction.update(proposalRef, {
        status: "accepted",
        acceptedBy: uid,
        acceptedByName: name,
        updatedAt: FieldValue.serverTimestamp()
      });
      notificationTargets = memberUids;
      notificationTitle = `${name}님이 약속을 수락했어요!`;
      notificationOffer = data.currentOffer;
      return;
    }

    transaction.update(proposalRef, {
      kind: "adjustment",
      currentOffer: { ...adjustedOffer, fromUid: uid, fromName: name },
      currentFromUid: uid,
      currentFromName: name,
      currentToUid: data.currentFromUid,
      currentToUids: [data.currentFromUid],
      currentToName: data.currentFromName,
      updatedAt: FieldValue.serverTimestamp()
    });
    notificationTargets = [data.currentFromUid];
    notificationTitle = `${name}님의 조율안이에요!`;
  });

  const deliveries = await Promise.all(notificationTargets.map((memberUid) =>
    sendProposalNotification(memberUid, notificationTitle, notificationOffer, appMode, coupleRef.id)));
  return { delivered: deliveries.some(Boolean) };
});

exports.sendMissYou = onCall(async (request) => {
  const uid = requireUid(request);
  const appMode = cleanAppMode(request.data?.appMode);
  const { profileRef: userRef, profile: appProfile, coupleRef, memberUids: recipientUids } =
    await getPairContext(uid, appMode, request.data?.coupleId);
  const recipientUsers = await Promise.all(recipientUids.map((memberUid) =>
    db.collection("users").doc(memberUid).get()));
  const now = Timestamp.now();

  await db.runTransaction(async (transaction) => {
    const currentProfile = await transaction.get(userRef);
    const currentAppProfile = getAppProfile(currentProfile.data(), appMode);
    const lastSentAt = currentAppProfile.lastMissYouAt?.toMillis() || 0;
    if (now.toMillis() - lastSentAt < 30000) {
      throw new HttpsError("resource-exhausted", "알림은 30초에 한 번 보낼 수 있어요.");
    }
    transaction.set(userRef, appProfileFields(appMode, { lastMissYouAt: now }), { merge: true });
  });

  const eventRef = coupleRef.collection("events").doc();
  await eventRef.set({
    type: "miss-you",
    fromUid: uid,
    fromName: appProfile.displayName || "상대",
    createdAt: FieldValue.serverTimestamp()
  });

  const deliveries = await Promise.all(recipientUsers.map(async (recipient, index) => {
    const token = recipient.data()?.fcmToken;
    if (!token) return false;
    try {
      await admin.messaging().send({
        token,
        data: {
          title: appMode === "mates" ? "까먹지마라" : "보고 싶어",
          appMode,
          coupleId: coupleRef.id,
          notificationType: "miss-you",
          body: appMode === "mates"
            ? `${appProfile.displayName || "멤버"}님이 그룹에 까먹지 말라고 전했어요.`
            : `${appProfile.displayName || "가족"}님이 가족에게 보고 싶대요 💗`,
          url: `/apps/${appMode}/?group=${encodeURIComponent(coupleRef.id)}`
        }
      });
      return true;
    } catch (error) {
      if (error.code === "messaging/registration-token-not-registered" ||
          error.code === "messaging/invalid-registration-token") {
        await db.collection("users").doc(recipientUids[index])
          .set({ fcmToken: FieldValue.delete() }, { merge: true });
      }
      console.error("Miss-you push notification failed.", error);
      throw new HttpsError("unavailable", "푸시 전송에 실패했어요. 알림 설정을 확인해주세요.");
    }
  }));
  return { delivered: deliveries.some(Boolean) };
});

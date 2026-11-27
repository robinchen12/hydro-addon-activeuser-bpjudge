import {
    Handler, Context, UserModel, db, TokenModel, ProblemModel, STATUS, ObjectId,
} from 'hydrooj';
import { HomeHandler } from 'hydrooj/src/handler/home';

const tokenColl = db.collection('token');
const recordColl = db.collection('record');
const documentColl = db.collection('document');
const docStatusColl = db.collection('document.status');

// docType constants (homework shares TYPE_CONTEST with rule='homework')
const TYPE_CONTEST = 30;
const TYPE_TRAINING = 40;

async function getUserActivity(domainId: string, uid: number) {
    const thirtyMinAgoSec = Math.floor((Date.now() - 30 * 60 * 1000) / 1000);
    const minObjectId = new ObjectId(thirtyMinAgoSec.toString(16).padStart(8, '0') + '0000000000000000');

    const recentRecords = await recordColl.find({
        domainId,
        uid,
        _id: { $gte: minObjectId },
    }).sort({ _id: -1 }).limit(10).toArray();

    const activity: any = {
        items: [],
        contest: null,
        training: null,
    };

    if (recentRecords.length) {
        // Collect unique pids and determine status
        const seenPids = new Set();
        for (const rdoc of recentRecords) {
            if (seenPids.has(rdoc.pid)) continue;
            seenPids.add(rdoc.pid);

            const isAccepted = recentRecords.some(
                (r) => r.pid === rdoc.pid && r.status === STATUS.STATUS_ACCEPTED,
            );

            let title = '';
            try {
                const pdoc = await ProblemModel.get(domainId, rdoc.pid);
                if (pdoc?.title) title = pdoc.title;
            } catch (e) { /* problem may not exist */ }

            activity.items.push({ pid: rdoc.pid, title, isAccepted });
            if (activity.items.length >= 3) break;
        }

        // Check if latest record is part of a contest / homework
        const latestRecord = recentRecords[0];
        if (latestRecord.contest) {
            try {
                const contestDoc = await documentColl.findOne({
                    domainId,
                    docId: latestRecord.contest,
                    docType: TYPE_CONTEST,
                });
                if (contestDoc) {
                    activity.contest = {
                        title: contestDoc.title,
                        type: contestDoc.rule === 'homework' ? 'homework' : 'contest',
                        docId: contestDoc.docId,
                    };
                }
            } catch (e) { /* ignore */ }
        }
    }

    // Check training enrollment
    try {
        const trainingStatus = await docStatusColl.findOne(
            { domainId, uid, docType: TYPE_TRAINING },
            { sort: { _id: -1 } },
        );
        if (trainingStatus) {
            const trainingDoc = await documentColl.findOne({
                domainId,
                docType: TYPE_TRAINING,
                docId: trainingStatus.docId,
            });
            if (trainingDoc) {
                activity.training = {
                    title: trainingDoc.title,
                    docId: trainingDoc.docId,
                };
            }
        }
    } catch (e) { /* ignore */ }

    return activity;
}

async function getActiveUser(domainId) {
    const res = await tokenColl.aggregate([
        { $match: { updateAt: { $gte: new Date(Date.now() - 120 * 60 * 1000) }, uid: { $gt: 1 } } },
        { $group: { _id: '$uid' } },
        { $lookup: { from: 'user', localField: '_id', foreignField: '_id', as: 'user' } },
        { $project: { _id: '$_id' } },
        { $unwind: '$_id' },
    ]).toArray();
    let udocs = await Promise.all(res.map(async (doc) => {
        const udoc = await UserModel.getById(domainId, doc._id);
        const sdoc = await TokenModel.getMostRecentSessionByUid(doc._id, ['updateAt', 'createAt']);
        udoc.updateAt = sdoc?.updateAt;
        udoc.activity = await getUserActivity(domainId, doc._id);
        return udoc;
    }));
    udocs = udocs.filter(u => u.updateAt && !Number.isNaN(u.updateAt.getTime()));
    const now = new Date();
    udocs.sort((a, b) => {
        return Math.abs(a.updateAt - now) - Math.abs(b.updateAt - now);
    });
    return [udocs];
}

export async function apply(ctx) {
    HomeHandler.prototype.getActiveUser = async (domainId, payload) => {
        return await getActiveUser(domainId);
    }
}
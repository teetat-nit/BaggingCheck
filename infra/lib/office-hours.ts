import * as cdk from 'aws-cdk-lib';
import type * as ecs from 'aws-cdk-lib/aws-ecs';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as rds from 'aws-cdk-lib/aws-rds';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as targets from 'aws-cdk-lib/aws-scheduler-targets';
import { Construct } from 'constructs';

/** Thailand time (Asia/Bangkok). */
export interface OfficeHoursSettings {
  startHour: number;
  stopHour: number;
  /** Days it starts, as EventBridge Scheduler week days: "MON-FRI", or "*" for every day. */
  startDays: string;
}

export interface OfficeHoursProps {
  settings: OfficeHoursSettings;
  cluster: ecs.ICluster;
  service: ecs.FargateService;
  db: rds.DatabaseInstance;
}

/**
 * Runs the POC in office hours only (ADR-013): the database starts first and the API 10 minutes
 * later; the API stops first and the database 5 minutes later. The stop runs every day, so a manual
 * start at the weekend does not stay on until Monday. EventBridge Scheduler calls ECS
 * and RDS directly, so there is no function to maintain. It may touch these two resources only,
 * never anything of Happy Path.
 */
export class OfficeHours extends Construct {
  constructor(scope: Construct, id: string, props: OfficeHoursProps) {
    super(scope, id);
    const { startHour, stopHour, startDays } = props.settings;

    const schedule = (
      sid: string,
      description: string,
      at: { hour: number; minute: number; weekDay: string },
      call: { service: string; action: string; iamAction: string; arn: string; input: object },
    ) =>
      new scheduler.Schedule(this, sid, {
        description,
        schedule: scheduler.ScheduleExpression.cron({
          minute: String(at.minute),
          hour: String(at.hour),
          weekDay: at.weekDay,
          timeZone: cdk.TimeZone.ASIA_BANGKOK,
        }),
        target: new targets.Universal({
          service: call.service,
          action: call.action,
          input: scheduler.ScheduleTargetInput.fromObject(call.input),
          policyStatements: [
            new iam.PolicyStatement({ actions: [call.iamAction], resources: [call.arn] }),
          ],
          // A late retry must not stop the POC the next morning or start it at night.
          maxEventAge: cdk.Duration.hours(1),
          retryAttempts: 10,
        }),
      });

    const dbCall = (verb: 'start' | 'stop') => ({
      service: 'rds',
      action: `${verb}DBInstance`,
      iamAction: verb === 'start' ? 'rds:StartDBInstance' : 'rds:StopDBInstance',
      arn: props.db.instanceArn,
      input: { DbInstanceIdentifier: props.db.instanceIdentifier },
    });
    const apiCall = (desiredCount: number) => ({
      service: 'ecs',
      action: 'updateService',
      iamAction: 'ecs:UpdateService',
      arn: props.service.serviceArn,
      input: {
        Cluster: props.cluster.clusterName,
        Service: props.service.serviceName,
        DesiredCount: desiredCount,
      },
    });

    schedule(
      'StartDb',
      'BagCheck POC: start the database',
      { hour: startHour, minute: 0, weekDay: startDays },
      dbCall('start'),
    );
    schedule(
      'StartApi',
      'BagCheck POC: start the API',
      { hour: startHour, minute: 10, weekDay: startDays },
      apiCall(1),
    );
    schedule(
      'StopApi',
      'BagCheck POC: stop the API',
      { hour: stopHour, minute: 0, weekDay: '*' },
      apiCall(0),
    );
    schedule(
      'StopDb',
      'BagCheck POC: stop the database',
      { hour: stopHour, minute: 5, weekDay: '*' },
      dbCall('stop'),
    );
  }
}
